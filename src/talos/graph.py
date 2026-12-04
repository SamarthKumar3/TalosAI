from __future__ import annotations

import asyncio
import hashlib
import json
import re
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Any, Never, TypedDict

from talos.config import PipelineDefinition, TalosConfig
from talos.context_window import ContextBudget, fit_messages
from talos.domain import Message, MessageAttachment, MessageRole, Usage
from talos.errors import (
    ConfigurationError,
    ExecutionBudgetExceededError,
    RunCancelledError,
    TalosError,
)
from talos.guardrails import GuardrailService
from talos.human_input import ASK_USER, ASK_USER_SPEC, HumanAnswer, HumanPrompt, parse_questions
from talos.knowledge import KnowledgeHit
from talos.providers.base import ModelProvider, ModelRequest
from talos.reliability import stream_with_retries
from talos.repository_index import RepositoryHit
from talos.tools.runtime import Approval, ToolError, ToolRegistry
from talos.why import safe_evidence

DeltaCallback = Callable[[str], Awaitable[None]]
ToolCallback = Callable[[str, str, str, int, str], Awaitable[None]]
RetryCallback = Callable[[int, float, TalosError], Awaitable[None]]
CompactionCallback = Callable[[Sequence[Message], int], Awaitable[None]]
PendingSteering = Callable[[], tuple[Message, ...]]
AppliedSteering = Callable[[Sequence[Message]], Awaitable[None]]


class _GraphState(TypedDict, total=False):
    user_input: str
    messages: Sequence[Message]
    response: str
    usage: Usage
    steps: int


@dataclass(frozen=True, slots=True)
class GraphResult:
    response: str
    usage: Usage
    citations: tuple[str, ...] = ()


class GraphPause(Exception):
    def __init__(self, prompt: HumanPrompt, continuation: dict[str, Any]) -> None:
        super().__init__(prompt.question)
        self.prompt = prompt
        self.continuation = continuation


class PipelineExecutor:
    """Execute sequential manifests directly; use LangGraph for branching manifests."""

    def __init__(self, pipeline: PipelineDefinition) -> None:
        self._pipeline = pipeline
        self._order = _sequential_order(pipeline)

    @property
    def supports_interactive_model(self) -> bool:
        return self._order is not None and self._order.count("chat_model_stream") == 1

    async def execute(
        self,
        *,
        config: TalosConfig,
        provider: ModelProvider,
        messages: Sequence[Message],
        user_input: str,
        emit_delta: DeltaCallback,
        cancelled: asyncio.Event,
        knowledge_hits: Sequence[KnowledgeHit] = (),
        repository_hits: Sequence[RepositoryHit] = (),
        tools: ToolRegistry | None = None,
        emit_tool: ToolCallback | None = None,
        emit_retry: RetryCallback | None = None,
        guardrails: GuardrailService | None = None,
        on_compact: CompactionCallback | None = None,
        human_input: bool = False,
        continuation: dict[str, Any] | None = None,
        answer: HumanAnswer | None = None,
        pending_steering: PendingSteering | None = None,
        applied_steering: AppliedSteering | None = None,
    ) -> GraphResult:
        order = self._order
        context = _ExecutionContext(
            config=config,
            provider=provider,
            emit_delta=emit_delta,
            cancelled=cancelled,
            knowledge_hits=knowledge_hits,
            repository_hits=repository_hits,
            tools=tools,
            emit_tool=emit_tool,
            emit_retry=emit_retry,
            guardrails=guardrails,
            on_compact=on_compact,
            pending_steering=pending_steering,
            applied_steering=applied_steering,
            human_input=human_input and self.supports_interactive_model,
            references=(
                continuation["references"]
                if continuation is not None
                else _source_references(knowledge_hits, repository_hits)
            ),
        )
        nodes = _ExecutionNodes(context)
        state: _GraphState = {
            "user_input": user_input,
            "messages": messages,
            "response": "",
            "usage": Usage(),
            "steps": 0,
        }
        if order is None:
            result = await _compile_graph(self._pipeline, nodes).ainvoke(state)
        else:
            handlers = nodes.handlers()
            for kind in order:
                if kind not in handlers:
                    raise ConfigurationError(f"Unsupported pipeline node kind: {kind}")
            remaining = (
                order[order.index("chat_model_stream") :] if continuation is not None else order
            )
            for kind in remaining:
                if kind == "chat_model_stream" and continuation is not None:
                    state.update(await nodes.model(state, continuation=continuation, answer=answer))
                else:
                    state.update(await handlers[kind](state))
            result = state
        return await _graph_result(result, context)


@dataclass(frozen=True, slots=True)
class _ExecutionContext:
    config: TalosConfig
    provider: ModelProvider
    emit_delta: DeltaCallback
    cancelled: asyncio.Event
    knowledge_hits: Sequence[KnowledgeHit]
    repository_hits: Sequence[RepositoryHit]
    tools: ToolRegistry | None
    emit_tool: ToolCallback | None
    emit_retry: RetryCallback | None
    guardrails: GuardrailService | None
    on_compact: CompactionCallback | None
    pending_steering: PendingSteering | None
    applied_steering: AppliedSteering | None
    human_input: bool
    references: dict[str, str]

    def model_specs(self) -> list[dict[str, Any]]:
        tools = self.tools.model_specs(human_input=self.human_input) if self.tools else []
        if self.human_input:
            tools.append(ASK_USER_SPEC)
        return tools


@dataclass(frozen=True, slots=True)
class _ModelTurn:
    response: str
    usage: Usage
    calls: dict[int, dict[str, str]]


class _ExecutionNodes:
    def __init__(self, context: _ExecutionContext) -> None:
        self.context = context

    async def input(self, state: _GraphState) -> dict[str, Any]:
        await asyncio.sleep(0)
        _check_cancelled(self.context.cancelled)
        if not state["user_input"].strip():
            raise ValueError("Input must not be empty")
        return {"steps": _next_step(state, self.context.config)}

    async def context_step(self, state: _GraphState) -> dict[str, Any]:
        await asyncio.sleep(0)
        _check_cancelled(self.context.cancelled)
        return {"steps": _next_step(state, self.context.config)}

    async def persist(self, state: _GraphState) -> dict[str, Any]:
        return await self.context_step(state)

    async def model(
        self,
        state: _GraphState,
        *,
        continuation: dict[str, Any] | None = None,
        answer: HumanAnswer | None = None,
    ) -> _GraphState:
        context = self.context
        if continuation is None:
            request_messages = _request_messages(state, context)
            history_start = len(request_messages) - len(state["messages"])
            retrieval_index = (
                history_start - 1 if context.knowledge_hits or context.repository_hits else None
            )
            usage, steps, tool_calls_used = Usage(), state.get("steps", 0), 0
        else:
            request_messages = [_restore_message(item) for item in continuation["messages"]]
            history_start = continuation["history_start"]
            retrieval_index = continuation["retrieval_index"]
            usage = Usage(**continuation["usage"])
            steps, tool_calls_used = continuation["steps"], continuation["tool_calls_used"]
            blocked = await _finish_tool_turn(request_messages, continuation, context, answer)
            if blocked is not None:
                return await _complete_response(blocked, usage, steps, context, inspect=False)
        while True:
            _check_cancelled(self.context.cancelled)
            steps = _next_step({"steps": steps}, self.context.config)
            config = self.context.config
            budget = ContextBudget(
                window_tokens=min(
                    config.model.context_window_tokens or config.budgets.max_tokens_per_run,
                    config.budgets.max_tokens_per_run - usage.input_tokens - usage.output_tokens,
                ),
                output_tokens=config.model.max_output_tokens,
                safety_tokens=config.model.context_safety_margin_tokens,
            )
            tools = context.model_specs()
            summary_limit = min(
                config.memory.max_summary_characters, max(128, budget.input_tokens // 16)
            )
            steering = context.pending_steering() if context.pending_steering else ()
            if steering:
                try:
                    request_messages, compacted, history_start = fit_messages(
                        [*request_messages, *steering],
                        tools,
                        budget,
                        history_start=history_start,
                        summary_characters=summary_limit,
                        retrieval_index=retrieval_index,
                        pinned_tail=len(steering),
                    )
                except ExecutionBudgetExceededError:
                    steering = ()
            if not steering:
                request_messages, compacted, history_start = fit_messages(
                    request_messages,
                    tools,
                    budget,
                    history_start=history_start,
                    summary_characters=summary_limit,
                    retrieval_index=retrieval_index,
                )
            if steering and context.applied_steering is not None:
                await context.applied_steering(steering)
            if compacted and self.context.on_compact is not None:
                await self.context.on_compact(compacted, summary_limit)
            turn = await _stream_turn(request_messages, usage, self.context)
            usage = turn.usage
            if not turn.calls:
                return await _complete_response(turn.response, usage, steps, self.context)
            _validate_tool_turn(turn, tool_calls_used, context)
            tool_calls_used += len(turn.calls)
            checkpoint = {
                "history_start": history_start,
                "retrieval_index": retrieval_index,
                "usage": asdict(usage),
                "steps": steps,
                "tool_calls_used": tool_calls_used,
                "calls": [turn.calls[index] for index in sorted(turn.calls)],
                "results": [],
            }
            blocked = await _finish_tool_turn(request_messages, checkpoint, context)
            if blocked is not None:
                return await _complete_response(blocked, usage, steps, self.context, inspect=False)

    def handlers(self) -> dict[str, Any]:
        return {
            "validated_input": self.input,
            "conversation_context": self.context_step,
            "knowledge_context": self.context_step,
            "chat_model_stream": self.model,
            "persist_response": self.persist,
        }


def _compile_graph(pipeline: PipelineDefinition, nodes: _ExecutionNodes) -> Any:
    try:
        from langgraph.graph import END, START, StateGraph
    except ImportError as exc:
        raise ConfigurationError(
            "Branching pipelines need 'pip install talos-runtime[graph]'."
        ) from exc

    graph = StateGraph(_GraphState)
    handlers = nodes.handlers()
    node_ids = {node.id for node in pipeline.nodes}
    incoming = {target for _, target in pipeline.edges}
    outgoing = {source for source, _ in pipeline.edges}
    starts = node_ids - incoming
    ends = node_ids - outgoing
    if len(starts) != 1 or len(ends) != 1:
        raise ConfigurationError("Phase 1 pipelines must have one start and one end node")
    for node in pipeline.nodes:
        handler = handlers.get(node.kind)
        if handler is None:
            raise ConfigurationError(f"Unsupported pipeline node kind: {node.kind}")
        graph.add_node(node.id, handler)
    graph.add_edge(START, next(iter(starts)))
    for source, target in pipeline.edges:
        graph.add_edge(source, target)
    graph.add_edge(next(iter(ends)), END)
    return graph.compile()


def _sequential_order(pipeline: PipelineDefinition) -> tuple[str, ...] | None:
    """Only optimize a complete, acyclic chain; preserve graph semantics otherwise."""
    kinds = {node.id: node.kind for node in pipeline.nodes}
    if len(kinds) != len(pipeline.nodes) or len(pipeline.edges) != len(kinds) - 1:
        return None
    successors: dict[str, str] = {}
    incoming: set[str] = set()
    for source, target in pipeline.edges:
        if source not in kinds or target not in kinds or source in successors or target in incoming:
            return None
        successors[source] = target
        incoming.add(target)
    starts = set(kinds) - incoming
    if len(starts) != 1:
        return None
    current = next(iter(starts))
    visited: set[str] = set()
    order: list[str] = []
    while current not in visited:
        visited.add(current)
        order.append(kinds[current])
        if current not in successors:
            return tuple(order) if len(visited) == len(kinds) else None
        current = successors[current]
    return None


def _request_messages(state: _GraphState, context: _ExecutionContext) -> list[Message]:
    messages = [
        Message(MessageRole.SYSTEM, context.config.system_prompt),
        *[Message(MessageRole.SYSTEM, skill.instructions) for skill in context.config.skills],
    ]
    has_attachments = any(
        message.role is MessageRole.USER and bool(message.attachments)
        for message in state["messages"]
    )
    context_message = _retrieval_context(context, has_attachments=has_attachments)
    if context_message is not None:
        messages.append(context_message)
    messages.extend(state["messages"])
    return messages


def _retrieval_context(
    context: _ExecutionContext, *, has_attachments: bool = False
) -> Message | None:
    if not context.knowledge_hits and not context.repository_hits and not has_attachments:
        return None
    attachment_notice = (
        "\n\nThe current user message includes a conversation-scoped document attachment. "
        "Do not claim that no document is attached. If retrieval returned no useful excerpts, "
        "say that the available excerpts are insufficient."
        if has_attachments
        else ""
    )
    if not context.knowledge_hits and not context.repository_hits:
        return Message(MessageRole.SYSTEM, attachment_notice.strip())
    knowledge = "\n\n".join(
        f"[{hit.marker}] {_knowledge_reference(hit)}\n{hit.chunk.text}"
        for hit in context.knowledge_hits
    )
    repository = "\n\n".join(
        f"[{hit.marker}] {hit.path}:{hit.start_line}-{hit.end_line} "
        f"(commit {hit.commit}, snapshot {hit.snapshot}"
        f"{', dirty' if hit.dirty else ''})\n{hit.text}"
        for hit in context.repository_hits
    )
    separator = "\n\n" if knowledge and repository else ""
    return Message(
        MessageRole.SYSTEM,
        context.config.knowledge_prompt.format(context=knowledge + separator + repository)
        + attachment_notice,
    )


async def _stream_turn(
    messages: Sequence[Message], usage: Usage, context: _ExecutionContext
) -> _ModelTurn:
    request = ModelRequest(
        model=context.config.model.model_id,
        messages=messages,
        max_output_tokens=context.config.model.max_output_tokens,
        temperature=context.config.model.temperature,
        tools=context.model_specs(),
    )
    response = ""
    calls: dict[int, dict[str, str]] = {}
    async for chunk in stream_with_retries(
        context.provider,
        request,
        context.config.model_retry,
        cancelled=context.cancelled,
        on_retry=context.emit_retry,
    ):
        _check_cancelled(context.cancelled)
        response += chunk.text
        usage = _updated_usage(usage, chunk.usage, context.config)
        for delta in chunk.tool_calls:
            call = calls.setdefault(delta.index, {"id": "", "name": "", "arguments": ""})
            call["id"] += delta.id
            call["name"] += delta.name
            call["arguments"] += delta.arguments
    return _ModelTurn(response, usage, calls)


def _updated_usage(usage: Usage, added: Usage | None, config: TalosConfig) -> Usage:
    if added is None:
        return usage
    updated = Usage(
        usage.input_tokens + added.input_tokens,
        usage.output_tokens + added.output_tokens,
    )
    if updated.input_tokens + updated.output_tokens > config.budgets.max_tokens_per_run:
        raise ExecutionBudgetExceededError("The run exceeded its configured token budget")
    return updated


async def _complete_response(
    response: str,
    usage: Usage,
    steps: int,
    context: _ExecutionContext,
    *,
    inspect: bool = True,
) -> _GraphState:
    if inspect and context.guardrails is not None:
        decision = context.guardrails.inspect(response, stage="output")
        if decision.blocked:
            response = decision.message or context.guardrails.runtime.block_message
    await context.emit_delta(response)
    return {"response": response, "usage": usage, "steps": steps}


def _validate_tool_turn(turn: _ModelTurn, tool_calls_used: int, context: _ExecutionContext) -> None:
    if turn.response:
        raise ConfigurationError("Provider mixed visible text and tool calls")
    if tool_calls_used + len(turn.calls) > context.config.budgets.max_tool_calls_per_run:
        raise ExecutionBudgetExceededError("Maximum tool calls reached")


async def _finish_tool_turn(
    messages: list[Message],
    state: dict[str, Any],
    context: _ExecutionContext,
    answer: HumanAnswer | None = None,
) -> str | None:
    calls: list[dict[str, str]] = state["calls"]
    results: list[str] = state["results"]
    action = state.pop("action", None)
    for call in calls[len(results) :]:
        _check_cancelled(context.cancelled)
        _validate_tool_call(call, context.config)
        arguments = _tool_arguments(call["arguments"])
        blocked = _guarded_value(arguments, "tool_input", context.guardrails)
        if blocked is not None:
            return blocked
        try:
            if call["name"] == ASK_USER and context.human_input:
                result = _question_result(arguments, messages, state, context, action, answer)
            else:
                result = await _tool_result(
                    call, arguments, messages, state, context, action, answer
                )
        finally:
            action, answer = None, None
        serialized = json.dumps(result, ensure_ascii=False)
        blocked = _guarded_text(serialized, "tool_output", context.guardrails)
        if blocked is not None:
            return blocked
        results.append(serialized)
    messages.append(
        Message(MessageRole.ASSISTANT, "", tool_calls=tuple(map(_assistant_tool_call, calls)))
    )
    messages.extend(
        Message(MessageRole.TOOL, text, tool_call_id=call["id"])
        for call, text in zip(calls, results, strict=True)
    )
    return None


def _pause(
    prompt: HumanPrompt,
    messages: list[Message],
    state: dict[str, Any],
    context: _ExecutionContext,
    action: dict[str, Any],
) -> Never:
    continuation = {
        **state,
        "messages": [
            dict(asdict(item), created_at=item.created_at.isoformat()) for item in messages
        ],
        "references": context.references,
        "action": action,
    }
    raise GraphPause(prompt, continuation)


def _restore_message(item: dict[str, Any]) -> Message:
    return Message(
        **dict(
            item,
            role=MessageRole(item["role"]),
            created_at=datetime.fromisoformat(item["created_at"]),
            tool_calls=tuple(item["tool_calls"]),
            attachments=tuple(MessageAttachment(**part) for part in item["attachments"]),
        )
    )


def _question_result(
    arguments: dict[str, Any],
    messages: list[Message],
    state: dict[str, Any],
    context: _ExecutionContext,
    action: dict[str, Any] | None,
    answer: HumanAnswer | None,
) -> dict[str, Any]:
    questions = parse_questions(arguments)
    answers: list[dict[str, str]] = [] if action is None else list(action["answers"])
    if answer is not None:
        question = questions[len(answers)]
        value = answer.custom if answer.custom is not None else question.options[answer.option or 0]
        answers.append({"question": question.question, "answer": value})
    if len(answers) < len(questions):
        question = questions[len(answers)]
        _pause(
            HumanPrompt(
                kind="question",
                question=question.question,
                options=question.options,
                index=len(answers) + 1,
                total=len(questions),
            ),
            messages,
            state,
            context,
            {"answers": answers},
        )
    return {"answers": answers}


async def _tool_result(
    call: dict[str, str],
    arguments: dict[str, Any],
    messages: list[Message],
    state: dict[str, Any],
    context: _ExecutionContext,
    action: dict[str, Any] | None,
    answer: HumanAnswer | None,
) -> Any:
    tools = context.tools
    name = call["name"]
    if tools is None or not tools.available_to_model(name, human_input=context.human_input):
        raise ToolError("The requested tool is unavailable to the model")
    if not tools.requires_approval(name):
        return await _invoke_tool(call, arguments, tools, context)
    tools.validate_arguments(name, arguments)
    digest = _argument_hash(arguments)
    version = tools.version(name)
    if action is None:
        details = safe_evidence(arguments, context.guardrails) if context.guardrails else arguments
        if details != arguments or _contains_sensitive_key(arguments):
            return {"status": "rejected", "reason": "Tool arguments could not be shown for review"}
        _pause(
            HumanPrompt(
                kind="approval",
                question=f"Allow Talos to run {name}?",
                options=["Approve once", "Reject"],
                tool=name,
                details=details,
            ),
            messages,
            state,
            context,
            {"version": version, "digest": digest, "call_id": call["id"]},
        )
    if action != {"version": version, "digest": digest, "call_id": call["id"]}:
        return {"status": "rejected", "reason": "Tool version or arguments changed"}
    if answer is None or answer.option != 0:
        return {"status": "rejected", "feedback": answer.custom if answer else None}

    async def approved(candidate: str, candidate_digest: str) -> bool:
        return candidate == name and candidate_digest == digest and tools.version(name) == version

    return await _invoke_tool(call, arguments, tools, context, approval=approved)


def _validate_tool_call(call: dict[str, str], config: TalosConfig) -> None:
    if (
        not call["id"]
        or not call["name"]
        or len(call["arguments"]) > config.tool_max_response_bytes
    ):
        raise ConfigurationError("Provider returned an invalid tool call")


def _tool_arguments(value: str) -> dict[str, Any]:
    try:
        arguments = json.loads(value)
    except json.JSONDecodeError as exc:
        raise ConfigurationError("Provider returned invalid tool arguments") from exc
    if not isinstance(arguments, dict):
        raise ConfigurationError("Provider tool arguments must be an object")
    return arguments


def _guarded_value(
    value: dict[str, Any], stage: str, guardrails: GuardrailService | None
) -> str | None:
    return _guarded_text(json.dumps(value, ensure_ascii=False, sort_keys=True), stage, guardrails)


def _guarded_text(value: str, stage: str, guardrails: GuardrailService | None) -> str | None:
    if guardrails is None:
        return None
    decision = guardrails.inspect(value, stage=stage)  # type: ignore[arg-type]
    return decision.message or guardrails.runtime.block_message if decision.blocked else None


async def _invoke_tool(
    call: dict[str, str],
    arguments: dict[str, Any],
    tools: ToolRegistry,
    context: _ExecutionContext,
    *,
    approval: Approval | None = None,
) -> Any:
    argument_hash = _argument_hash(arguments)
    version = tools.version(call["name"])
    started = time.perf_counter()
    try:
        result = await tools.call(call["name"], arguments, approval=approval)
    except ToolError:
        await _emit_tool_result(call["name"], argument_hash, version, started, "failed", context)
        raise
    await _emit_tool_result(call["name"], argument_hash, version, started, "completed", context)
    return result


def _argument_hash(arguments: dict[str, Any]) -> str:
    return hashlib.sha256(
        json.dumps(arguments, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    ).hexdigest()


def _contains_sensitive_key(value: Any) -> bool:
    if isinstance(value, dict):
        return any(
            re.search(r"password|secret|token|api.?key|credential", key, re.I)
            or _contains_sensitive_key(item)
            for key, item in value.items()
        )
    if isinstance(value, list):
        return any(map(_contains_sensitive_key, value))
    return False


async def _emit_tool_result(
    name: str,
    argument_hash: str,
    version: str,
    started: float,
    status: str,
    context: _ExecutionContext,
) -> None:
    if context.emit_tool is not None:
        await context.emit_tool(
            name,
            argument_hash,
            version,
            int((time.perf_counter() - started) * 1000),
            status,
        )


def _assistant_tool_call(call: dict[str, str]) -> dict[str, Any]:
    return {
        "id": call["id"],
        "type": "function",
        "function": {"name": call["name"], "arguments": call["arguments"]},
    }


async def _graph_result(result: _GraphState, context: _ExecutionContext) -> GraphResult:
    referenced = set(re.findall(r"\[[KR]\d+\]", result["response"]))
    valid = set(context.references)
    if referenced - valid:
        raise ConfigurationError("Model cited a source that was not supplied")
    blocked = context.guardrails is not None and result["response"].startswith(
        context.guardrails.runtime.block_message
    )
    if context.config.rag.mode == "advanced" and valid and not referenced and not blocked:
        referenced = valid
    response = result["response"]
    if referenced:
        source_block = "\n\nSources:\n" + "\n".join(
            f"- {marker} {context.references[marker]}" for marker in sorted(referenced)
        )
        response += source_block
        await context.emit_delta(source_block)
    return GraphResult(response, result["usage"], tuple(sorted(referenced)))


def _source_references(
    knowledge_hits: Sequence[KnowledgeHit], repository_hits: Sequence[RepositoryHit]
) -> dict[str, str]:
    references = {f"[{hit.marker}]": _knowledge_reference(hit) for hit in knowledge_hits}
    references.update(
        {
            f"[{hit.marker}]": (
                f"{hit.path}:{hit.start_line}-{hit.end_line} "
                f"(commit {hit.commit}, snapshot {hit.snapshot})"
            )
            for hit in repository_hits
        }
    )
    return references


def _next_step(state: _GraphState, config: TalosConfig) -> int:
    next_step = state.get("steps", 0) + 1
    if next_step > config.budgets.max_agent_steps:
        raise ExecutionBudgetExceededError("Maximum agent steps reached")
    return next_step


def _knowledge_reference(hit: KnowledgeHit) -> str:
    if hit.chunk.page_number is not None:
        return f"{hit.chunk.source_name}:page {hit.chunk.page_number}"
    return f"{hit.chunk.source_name}:{hit.chunk.start_line}-{hit.chunk.end_line}"


def _check_cancelled(cancelled: asyncio.Event) -> None:
    if cancelled.is_set():
        raise RunCancelledError("The agent run was cancelled")

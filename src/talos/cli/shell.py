from __future__ import annotations

import asyncio
import inspect
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import httpx
from prompt_toolkit.patch_stdout import patch_stdout

from talos.agent import TalosAgent
from talos.cli.message_queue import MessageQueue, QueuedMessage
from talos.cli.rendering import ShellRenderer, safe_configuration_rows
from talos.cli.routing import COMMANDS, InputKind, RoutedInput, route_input
from talos.errors import RunCancelledError, TalosError
from talos.events import EventType, RuntimeEvent
from talos.human_input import HumanAnswer, HumanInputError, HumanPrompt
from talos.skills import Skill
from talos.why import parse_why_offset

_TOOLS_COMMAND = "/tools"
_SKILLS_COMMAND = "/skills"
_KNOWLEDGE_COMMAND = "/knowledge"
_REPOSITORY_COMMAND = "/repo"


class PromptReader(Protocol):
    async def read(self, prompt: str) -> str: ...


@dataclass(frozen=True, slots=True)
class Exchange:
    prompt: str
    response: str


class TalosShell:
    def __init__(
        self,
        *,
        agent: TalosAgent,
        reader: PromptReader,
        renderer: ShellRenderer,
        prompt_name: str,
        ui_opener: Callable[[], Awaitable[bool]] | None = None,
        knowledge_importer: Callable[[str], Awaitable[str]] | None = None,
        skill_updater: Callable[[str, str], Awaitable[tuple[Skill, ...]]] | None = None,
        repository_handler: Callable[[tuple[str, ...], str], Awaitable[str]] | None = None,
        artifacts_directory: Path | None = None,
    ) -> None:
        self._agent = agent
        self._reader = reader
        self._renderer = renderer
        self._prompt_name = prompt_name
        self._ui_opener = ui_opener
        self._knowledge_importer = knowledge_importer
        self._skill_updater = skill_updater
        self._repository_handler = repository_handler
        self._artifacts_directory = artifacts_directory
        self._conversation_id: str | None = None
        self._active_run_id: str | None = None
        self._history: list[Exchange] = []
        self._input_tokens = 0
        self._output_tokens = 0
        self._queues: dict[str | None, MessageQueue] = {}
        self._steering_tasks: set[asyncio.Task[None]] = set()
        self._stop_requested = False

    @property
    def _queue(self) -> MessageQueue:
        return self._queues.setdefault(self._conversation_id, MessageQueue())

    async def run(self) -> None:
        self._renderer.welcome(self._agent.config.agent_name, self._agent.config.model.model_id)
        while True:
            try:
                queue = self._queue
                prompt = f"{self._prompt_name}> "
                read_queue = getattr(self._reader, "read_queue", None)
                if read_queue is not None and (queue.items or queue.draft):
                    value = await read_queue(
                        prompt,
                        queue,
                        running=False,
                        steer=self._send_now,
                        cancel_run=self._cancel_active,
                    )
                else:
                    value = await self._reader.read(prompt)
            except EOFError:
                self._renderer.text("Goodbye.")
                return
            except KeyboardInterrupt:
                continue
            routed = route_input(value)
            if routed.kind is InputKind.EMPTY:
                selected = queue.next_message()
                if selected is not None:
                    await self._run_message(selected.text, queued=selected)
                continue
            if routed.kind is InputKind.INVALID:
                self._renderer.text(routed.error, style="yellow")
                continue
            if routed.kind is InputKind.COMMAND:
                queue.draft = ""
                if await self._run_command(routed):
                    return
                continue
            queue.draft = ""
            if queue.items:
                if queue.enqueue(routed.text):
                    queue.auto_advance = True
                    selected = queue.next_message()
                    if selected is not None:
                        await self._run_message(selected.text, queued=selected)
            else:
                await self._run_message(routed.text)

    async def _run_message(
        self,
        prompt: str,
        *,
        pending: Mapping[str, object] | None = None,
        queued: QueuedMessage | None = None,
    ) -> None:
        while True:
            self._stop_requested = False
            completed = await self._run_one_message(prompt, pending=pending, queued=queued)
            queue = self._queue
            queue.auto_advance = completed and not self._stop_requested
            queued = queue.next_message()
            if queued is None:
                return
            prompt, pending = queued.text, None

    async def _run_one_message(
        self,
        prompt: str,
        *,
        pending: Mapping[str, object] | None,
        queued: QueuedMessage | None,
    ) -> bool:
        response = ""
        completed = False
        retain_steering = False
        if queued is not None:
            queued.sending = True
        try:
            if pending is not None:
                self._active_run_id = str(pending["run_id"])
                stream = await self._ask_human(pending)
            elif hasattr(self._agent, "resume"):
                stream = self._agent.stream(
                    prompt,
                    conversation_id=self._conversation_id,
                    human_input=True,
                    idempotency_key=queued.id if queued and self._conversation_id else None,
                )
            else:
                stream = self._agent.stream(prompt, conversation_id=self._conversation_id)
            while True:
                try:
                    delta, next_question, completed = await self._read_with_queue(stream, queued)
                except HumanInputError as exc:
                    if pending is None:
                        raise
                    self._renderer.text(str(exc), style="yellow")
                    stream = await self._ask_human(pending)
                    continue
                response += delta
                retain_steering = next_question is not None
                if next_question is None:
                    break
                pending = next_question
                stream = await self._ask_human(pending)
            self._renderer.end_response()
            self._history.append(Exchange(prompt, response))
            if self._artifacts_directory is not None:
                from talos.repository_diagrams import is_diagram_request, write_hld

                if is_diagram_request(prompt) and "```mermaid" in response:
                    try:
                        target = write_hld(response, self._artifacts_directory)
                        self._renderer.text(
                            f"Mermaid file: {target} (open in https://mermaid.live)"
                        )
                    except TalosError as exc:
                        self._renderer.text(f"Diagram could not be saved: {exc}", style="yellow")
        except KeyboardInterrupt:
            if self._active_run_id is not None:
                if pending is None or not hasattr(self._agent, "cancel_pending"):
                    self._agent.cancel(self._active_run_id)
                else:
                    await self._agent.cancel_pending(self._active_run_id)
            self._renderer.end_response()
            self._renderer.text("Run cancelled. The shell is still active.", style="yellow")
        except RunCancelledError:
            self._renderer.end_response()
            self._renderer.text("Run cancelled. The shell is still active.", style="yellow")
        except TalosError as exc:
            self._renderer.end_response()
            self._renderer.text(f"{exc.code}: {exc}", style="red")
        except httpx.HTTPError:
            self._renderer.end_response()
            self._renderer.text(
                "Could not reach the local runtime. Run talos doctor and retry.", style="red"
            )
        except EOFError:
            self._renderer.text(
                "The question is still open. Use /history with the conversation ID to return."
            )
        finally:
            if queued is not None:
                queued.sending = False
            if self._active_run_id is not None and not retain_steering:
                self._queue.clear_steering(self._active_run_id)
            self._active_run_id = None
        return completed

    async def _read_with_queue(
        self,
        stream: AsyncIterator[RuntimeEvent],
        queued: QueuedMessage | None,
    ) -> tuple[str, Mapping[str, object] | None, bool]:
        read_queue = getattr(self._reader, "read_queue", None)
        if read_queue is None:
            return await self._read_run_stream(stream, queued)
        with patch_stdout(raw=True):
            reader = asyncio.create_task(
                read_queue(
                    f"{self._prompt_name}> ",
                    self._queue,
                    running=True,
                    steer=self._send_now,
                    cancel_run=self._cancel_active,
                )
            )
            try:
                return await self._read_run_stream(stream, queued)
            finally:
                reader.cancel()
                with suppress(asyncio.CancelledError, EOFError, KeyboardInterrupt):
                    await reader

    async def _read_run_stream(
        self,
        stream: AsyncIterator[RuntimeEvent],
        queued: QueuedMessage | None = None,
    ) -> tuple[str, Mapping[str, object] | None, bool]:
        response = ""
        pending = None
        completed = False
        async for event in stream:
            if event.type in {EventType.RUN_STARTED, EventType.RUN_RESUMED}:
                if self._conversation_id is None and None in self._queues:
                    self._queues[event.conversation_id] = self._queues.pop(None)
                self._active_run_id = event.run_id
                self._conversation_id = event.conversation_id
                if queued is not None and event.type is EventType.RUN_STARTED:
                    self._queue.remove(queued.id)
                    self._refresh_queue()
                if self._stop_requested:
                    self._agent.cancel(event.run_id)
            elif event.type is EventType.HUMAN_INPUT_REQUIRED:
                pending = event.payload
            elif event.type is EventType.STEERING_APPLIED:
                self._queue.remove(str(event.payload["message_id"]))
                self._refresh_queue()
            elif event.type is EventType.RESPONSE_DELTA:
                delta = str(event.payload["text"])
                response += delta
                self._renderer.delta(delta)
            elif event.type is EventType.RESPONSE_COMPLETED:
                usage = event.payload["usage"]
                if not isinstance(usage, dict):
                    raise TypeError("Runtime usage payload is invalid")
                self._input_tokens += int(usage["input_tokens"])
                self._output_tokens += int(usage["output_tokens"])
            elif event.type is EventType.RUN_COMPLETED:
                completed = True
            elif event.type is EventType.RUN_CANCELLED:
                self._stop_requested = True
        return response, pending, completed

    def _refresh_queue(self) -> None:
        refresh = getattr(self._reader, "refresh_queue", None)
        if refresh is not None:
            refresh()

    def _cancel_active(self) -> None:
        self._stop_requested = True
        if self._active_run_id is not None:
            self._agent.cancel(self._active_run_id)

    def _send_now(self, queued: QueuedMessage) -> None:
        run_id = self._active_run_id
        if run_id is None or self._stop_requested or queued.steering_run is not None:
            return
        queued.steering_run = run_id
        task = asyncio.create_task(self._steer(run_id, queued))
        self._steering_tasks.add(task)
        task.add_done_callback(self._steering_tasks.discard)

    async def _steer(self, run_id: str, queued: QueuedMessage) -> None:
        try:
            accepted = self._agent.steer(run_id, queued.id, queued.text)
            if inspect.isawaitable(accepted):
                accepted = await accepted
            if accepted:
                return
        except (TalosError, httpx.HTTPError):
            self._renderer.text("Talos could not accept the steering message. It is still queued.")
        if queued.steering_run == run_id:
            queued.steering_run = None
            self._refresh_queue()

    async def _ask_human(self, pending: Mapping[str, object]) -> AsyncIterator[RuntimeEvent]:
        question = HumanPrompt.model_validate(pending)
        assert self._active_run_id is not None
        reader = getattr(self._reader, "read_human_input", None)
        if reader is not None:
            answer: HumanAnswer = await reader(question)
        else:
            self._renderer.text(question.question)
            if question.details:
                self._renderer.text(json.dumps(question.details, ensure_ascii=False, indent=2))
            for index, option in enumerate(question.options, start=1):
                self._renderer.text(f"{index}. {option}")
            self._renderer.text(f"{question.index}/{question.total}")
            while True:
                value = (
                    await self._reader.read("Choose a number or enter a custom value: ")
                ).strip()
                if 0 < len(value) <= 2000:
                    break
            answer = (
                HumanAnswer(option=int(value) - 1)
                if value in {str(index) for index in range(1, len(question.options) + 1)}
                else HumanAnswer(custom=value)
            )
        return self._agent.resume(self._active_run_id, question.id, answer)

    async def _run_command(self, routed: RoutedInput) -> bool:
        command = routed.command
        commands_with_arguments = {
            _TOOLS_COMMAND,
            "/rag",
            "/why",
            "/history",
            _KNOWLEDGE_COMMAND,
            _SKILLS_COMMAND,
            _REPOSITORY_COMMAND,
        }
        if routed.arguments and command not in commands_with_arguments:
            self._renderer.text(f"{command} does not accept arguments yet.", style="yellow")
            return False
        if command == "/exit":
            self._renderer.text("Goodbye.")
            return True
        handlers: dict[str, Callable[[RoutedInput], Awaitable[None] | None]] = {
            "/new": self._command_new,
            "/history": self._command_history,
            "/clear": self._command_clear,
            "/status": self._command_status,
            "/config": self._command_config,
            "/usage": self._command_usage,
            "/trace": self._command_trace,
            "/why": self._command_why,
            "/help": self._command_help,
            "/ui": self._command_ui,
            _TOOLS_COMMAND: self._command_tools,
            _SKILLS_COMMAND: self._command_skills,
            _KNOWLEDGE_COMMAND: self._command_knowledge,
            "/rag": self._command_rag,
            _REPOSITORY_COMMAND: self._command_repository,
        }
        handler = handlers.get(command)
        if handler is not None:
            result = handler(routed)
            if inspect.isawaitable(result):
                await result
        return False

    async def _command_new(self, _: RoutedInput) -> None:
        conversation = await self._agent.new_conversation()
        self._conversation_id = conversation.id
        self._renderer.text("Started a new conversation.")

    async def _command_history(self, routed: RoutedInput) -> None:
        if routed.arguments:
            if len(routed.arguments) != 1:
                self._renderer.text(
                    "Use /history or /history CONVERSATION_ID to resume retained history."
                )
                return
            try:
                conversation = await self._agent.get_conversation(routed.arguments[0])
                self._conversation_id = conversation.id
                self._renderer.text(
                    f"Selected conversation {conversation.id}. Use /why to inspect it."
                )
                pending = await self._agent.pending_input(conversation.id)
                if pending is not None:
                    await self._run_message("", pending=pending)
            except TalosError as exc:
                self._renderer.text(str(exc), style="yellow")
            return
        self._render_history()

    def _command_clear(self, _: RoutedInput) -> None:
        self._renderer.clear()

    def _command_status(self, _: RoutedInput) -> None:
        self._renderer.table(
            "Status",
            (
                ("Runtime", "local SDK"),
                ("Conversation", self._conversation_id or "not started"),
                ("Provider", self._agent.config.provider.display_name),
                ("Model", self._agent.config.model.model_id),
            ),
        )

    def _command_config(self, _: RoutedInput) -> None:
        self._renderer.table("Configuration", safe_configuration_rows(self._agent.config.raw))

    async def _command_usage(self, _: RoutedInput) -> None:
        usage = await self._agent.usage_report()
        estimated_cost = usage.get("estimated_cost")
        currency = usage.get("currency")
        cost = (
            f"{estimated_cost} {currency}" if estimated_cost is not None and currency else "unknown"
        )
        self._renderer.table(
            "Workspace usage",
            (
                ("Runs", str(usage.get("runs", 0))),
                ("Model calls", str(usage.get("model_calls", 0))),
                ("Input tokens", str(usage.get("input_tokens", 0))),
                ("Output tokens", str(usage.get("output_tokens", 0))),
                ("Retrieval requests", str(usage.get("retrieval_requests", 0))),
                ("Tool executions", str(usage.get("tool_executions", 0))),
                ("Estimated cost", cost),
            ),
        )

    async def _command_trace(self, _: RoutedInput) -> None:
        trace = await self._agent.trace()
        if trace is None:
            self._renderer.text("No completed or active run trace is available.")
            return
        error = trace.get("error")
        self._renderer.table(
            "Latest run trace",
            (
                ("Run", str(trace["run_id"])),
                ("Trace", str(trace["trace_id"])),
                ("State", str(trace["state"])),
                ("Duration", f"{trace['duration_ms']} ms"),
                ("Retrieval results", str(trace["retrieval_count"])),
                ("Tool calls", str(trace["tool_calls"])),
                ("Retries", str(trace["retries"])),
                ("Error", str(error.get("code")) if isinstance(error, dict) else "none"),
            ),
        )
        self._renderer.table(
            "Trace spans",
            [
                (str(span["name"]), f"{span['duration_ms']} ms · {span['status']}")
                for span in trace["spans"]
            ],
        )

    async def _command_why(self, routed: RoutedInput) -> None:
        try:
            offset = parse_why_offset(routed.arguments)
            if self._conversation_id is None:
                self._renderer.text(
                    "There are no previous Talos responses to inspect in this conversation."
                )
                return
            report = await self._agent.why_report(self._conversation_id, offset)
            self._renderer.table(
                "TALOS - DECISION AUTOPSY",
                [
                    (
                        "Target response",
                        f"#{report.target.response_number} ({report.target.offset})",
                    ),
                    ("Message", report.target.message_id),
                    ("Run", report.target.run_id or "Unavailable"),
                ],
            )
            for section in report.sections:
                self._renderer.table(
                    section.title,
                    [
                        ("Evidence", section.status),
                        *(("Observed", fact) for fact in section.facts),
                        *(
                            (str(key), str(value))
                            for record in section.records
                            for key, value in record.items()
                        ),
                    ],
                )
            for limitation in report.limitations:
                self._renderer.text(limitation)
        except TalosError as exc:
            self._renderer.text(str(exc), style="yellow")

    def _command_help(self, _: RoutedInput) -> None:
        self._render_help()

    async def _command_ui(self, _: RoutedInput) -> None:
        if self._ui_opener is None:
            self._renderer.text("The local Web UI is unavailable in this runtime.")
            return
        await self._ui_opener()
        self._renderer.text("Opened the local Web UI.")

    async def _command_tools(self, routed: RoutedInput) -> None:
        if not routed.arguments:
            self._renderer.table(
                "Available tools", [(name, "enabled") for name in self._agent.list_tools()]
            )
            return
        if len(routed.arguments) < 3 or routed.arguments[0] != "call":
            self._renderer.text("Use /tools or /tools call NAME JSON_OBJECT")
            return
        try:
            arguments = json.loads(routed.raw_arguments.split(maxsplit=2)[2])
            if not isinstance(arguments, dict):
                raise ValueError("Tool arguments must be a JSON object")
            result = await self._agent.call_tool(routed.arguments[1], arguments)
            self._renderer.text(json.dumps(result, ensure_ascii=False))
        except (ValueError, TalosError) as exc:
            self._renderer.text(str(exc), style="red")

    async def _command_skills(self, routed: RoutedInput) -> None:
        if not routed.arguments:
            self._renderer.table(
                "Active skills", [(skill.id, skill.version) for skill in self._agent.list_skills()]
            )
            return
        valid = len(routed.arguments) == 2 and routed.arguments[0] in {"add", "enable", "disable"}
        if not valid:
            self._renderer.text("Use /skills [add PATH|enable ID|disable ID]")
            return
        if self._skill_updater is None:
            self._renderer.text("Skill management is unavailable in this runtime.")
            return
        try:
            skills = await self._skill_updater(routed.arguments[0], routed.arguments[1])
            self._renderer.text("Active skills: " + ", ".join(skill.id for skill in skills))
        except (TalosError, OSError, httpx.HTTPError) as exc:
            self._renderer.text(str(exc), style="red")

    async def _command_knowledge(self, routed: RoutedInput) -> None:
        if len(routed.arguments) == 2 and routed.arguments[0] == "add":
            await self._command_knowledge_add(routed.arguments[1])
            return
        if routed.arguments:
            self._renderer.text("Use /knowledge or /knowledge add PROJECT_FILE")
            return
        sources = await self._agent.list_knowledge()
        self._renderer.table(
            "Knowledge sources",
            [
                (
                    item["name"] if isinstance(item, dict) else item.name,
                    str(item["chunk_count"] if isinstance(item, dict) else item.chunk_count),
                )
                for item in sources
            ],
        )

    async def _command_knowledge_add(self, path: str) -> None:
        if self._knowledge_importer is None:
            self._renderer.text("Knowledge import requires the local service.")
            return
        try:
            job_id = await self._knowledge_importer(path)
            self._renderer.text(f"Knowledge ingestion queued: {job_id}")
        except (TalosError, OSError) as exc:
            self._renderer.text(str(exc), style="red")

    async def _command_rag(self, routed: RoutedInput) -> None:
        if not routed.arguments:
            self._renderer.text("Use /rag SEARCH_QUERY")
            return
        hits = await self._agent.search_knowledge(" ".join(routed.arguments))
        self._renderer.table(
            "Knowledge matches",
            [
                (
                    item["marker"] if isinstance(item, dict) else item.marker,
                    item["source_name"] if isinstance(item, dict) else item.chunk.source_name,
                )
                for item in hits
            ],
        )

    async def _command_repository(self, routed: RoutedInput) -> None:
        if self._repository_handler is None:
            self._renderer.text("Repository indexing requires the local service.")
            return
        try:
            if self._conversation_id is None:
                self._conversation_id = (await self._agent.new_conversation()).id
            self._renderer.text(
                await self._repository_handler(routed.arguments, self._conversation_id)
            )
        except (TalosError, OSError, httpx.HTTPError) as exc:
            self._renderer.text(str(exc), style="red")

    def _render_help(self) -> None:
        descriptions = {
            "/help": "Show commands",
            "/exit": "Leave the shell; runtime state is preserved",
            "/new": "Start a conversation using current configuration",
            "/history": "Show this shell's completed exchanges",
            "/clear": "Clear the terminal",
            "/status": "Show runtime and conversation status",
            "/config": "Show safe resolved configuration",
            "/usage": "Show session token usage",
            _REPOSITORY_COMMAND: "Index, ask about a repository, or save its Mermaid HLD",
            _KNOWLEDGE_COMMAND: "Knowledge status",
            "/rag": "Retrieval status",
            _TOOLS_COMMAND: "Tool status",
            _SKILLS_COMMAND: "Skill status",
            "/trace": "Trace status",
            "/why": "Inspect a previous response: /why or /why -N",
            "/ui": "Local Web UI status",
        }
        self._renderer.table("Commands", [(command, descriptions[command]) for command in COMMANDS])

    def _render_history(self) -> None:
        if not self._history:
            self._renderer.text("No completed exchanges in this shell.")
            return
        rows: Sequence[tuple[str, str]] = [
            (str(index), f"{item.prompt} → {item.response}")
            for index, item in enumerate(self._history, start=1)
        ]
        self._renderer.table("Session history", rows)

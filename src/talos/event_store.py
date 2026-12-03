from __future__ import annotations

import asyncio
from copy import deepcopy
from typing import Any, Protocol

from talos.events import EventType, RuntimeEvent


class RuntimeEventStore(Protocol):
    async def list_tool_events(self, conversation_id: str) -> list[RuntimeEvent]: ...

    async def append(
        self, event: RuntimeEvent, *, checkpoint: dict[str, Any] | None = None
    ) -> None: ...

    async def human_input(self, run_id: str) -> dict[str, Any] | None: ...

    async def pending_human_input(self, conversation_id: str) -> dict[str, Any] | None: ...

    async def claim_human_input(self, run_id: str, interaction_id: str) -> bool: ...

    async def list_for_run(self, run_id: str, *, after_sequence: int = 0) -> list[RuntimeEvent]: ...

    async def list_recent_run_ids(self, *, limit: int) -> list[str]: ...


class InMemoryRuntimeEventStore:
    def __init__(self) -> None:
        self.events: list[RuntimeEvent] = []
        self._checkpoints: dict[str, dict[str, Any]] = {}
        self._lock = asyncio.Lock()

    async def append(
        self, event: RuntimeEvent, *, checkpoint: dict[str, Any] | None = None
    ) -> None:
        async with self._lock:
            self.events.append(event)
            if checkpoint is not None:
                self._checkpoints[event.run_id] = deepcopy(checkpoint)

    async def human_input(self, run_id: str) -> dict[str, Any] | None:
        async with self._lock:
            return deepcopy(self._checkpoints.get(run_id))

    async def pending_human_input(self, conversation_id: str) -> dict[str, Any] | None:
        async with self._lock:
            return next(
                (
                    deepcopy(item)
                    for item in reversed(self._checkpoints.values())
                    if item["conversation_id"] == conversation_id
                ),
                None,
            )

    async def claim_human_input(self, run_id: str, interaction_id: str) -> bool:
        async with self._lock:
            checkpoint = self._checkpoints.get(run_id)
            if checkpoint is None or checkpoint["prompt"]["id"] != interaction_id:
                return False
            del self._checkpoints[run_id]
            return True

    async def list_tool_events(self, conversation_id: str) -> list[RuntimeEvent]:
        async with self._lock:
            return [
                event
                for event in self.events
                if event.conversation_id == conversation_id
                and event.type in {EventType.TOOL_COMPLETED, EventType.TOOL_FAILED}
            ]

    async def list_for_run(self, run_id: str, *, after_sequence: int = 0) -> list[RuntimeEvent]:
        async with self._lock:
            return [
                event
                for event in self.events
                if event.run_id == run_id and event.sequence > after_sequence
            ]

    async def list_recent_run_ids(self, *, limit: int) -> list[str]:
        if limit < 1:
            raise ValueError("Trace list limit must be positive")
        async with self._lock:
            latest: dict[str, RuntimeEvent] = {}
            for event in self.events:
                current = latest.get(event.run_id)
                if current is None or event.occurred_at > current.occurred_at:
                    latest[event.run_id] = event
            return [
                event.run_id
                for event in sorted(
                    latest.values(), key=lambda item: item.occurred_at, reverse=True
                )[:limit]
            ]

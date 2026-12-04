from __future__ import annotations

from dataclasses import dataclass, field
from uuid import uuid4

from talos.steering import MAX_QUEUED_MESSAGES


@dataclass(slots=True)
class QueuedMessage:
    text: str
    id: str = field(default_factory=lambda: str(uuid4()))
    steering_run: str | None = None
    sending: bool = False

    def update_text(self, text: str) -> None:
        if text != self.text:
            self.text = text
            self.id = str(uuid4())


@dataclass(slots=True)
class MessageQueue:
    items: list[QueuedMessage] = field(default_factory=list)
    draft: str = ""
    editing: QueuedMessage | None = None
    held_draft: str = ""
    preferred: QueuedMessage | None = None
    auto_advance: bool = False

    @property
    def full(self) -> bool:
        return len(self.items) >= MAX_QUEUED_MESSAGES

    def enqueue(self, text: str) -> bool:
        if self.full or not text.strip():
            return False
        self.items.append(QueuedMessage(text.strip()))
        return True

    def next_message(self) -> QueuedMessage | None:
        selected, self.preferred = self.preferred, None
        if selected is None and self.auto_advance and self.items:
            selected = self.items[0]
        return selected if selected is not self.editing else None

    def remove(self, message_id: str) -> None:
        self.items[:] = [item for item in self.items if item.id != message_id]

    def clear_steering(self, run_id: str) -> None:
        for item in self.items:
            if item.steering_run == run_id:
                item.steering_run = None

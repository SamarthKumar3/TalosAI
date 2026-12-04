from __future__ import annotations

import getpass
import json
import os
import subprocess
from collections.abc import Callable, Mapping
from pathlib import Path

from prompt_toolkit import PromptSession
from prompt_toolkit.buffer import Buffer
from prompt_toolkit.completion import WordCompleter
from prompt_toolkit.document import Document
from prompt_toolkit.filters import Condition
from prompt_toolkit.formatted_text import FormattedText
from prompt_toolkit.history import FileHistory, History, InMemoryHistory
from prompt_toolkit.key_binding import KeyBindings
from prompt_toolkit.key_binding.key_processor import KeyPressEvent
from prompt_toolkit.utils import get_cwidth

from talos.cli.message_queue import MessageQueue, QueuedMessage
from talos.cli.routing import COMMANDS
from talos.human_input import HumanAnswer, HumanPrompt


def resolve_prompt_name(
    environment: Mapping[str, str],
    *,
    project_root: Path,
) -> str:
    configured = environment.get("TALOS_PROMPT_NAME", "").strip()
    if configured:
        return configured
    try:
        result = subprocess.run(
            ["git", "config", "--get", "user.name"],
            cwd=project_root,
            check=False,
            capture_output=True,
            text=True,
            timeout=2,
            shell=False,
        )
        git_name = result.stdout.strip()
        if result.returncode == 0 and git_name:
            return git_name
    except (OSError, subprocess.SubprocessError):
        pass
    return getpass.getuser().strip() or os.environ.get("USERNAME", "").strip() or "user"


class PromptToolkitReader:
    def __init__(self, *, history_path: Path, history_enabled: bool) -> None:
        if history_enabled:
            history_path.parent.mkdir(parents=True, exist_ok=True)
            history: History = FileHistory(str(history_path))
        else:
            history = InMemoryHistory()
        bindings = KeyBindings()

        @bindings.add("enter")
        def accept_input(event: KeyPressEvent) -> None:
            event.current_buffer.validate_and_handle()

        @bindings.add("escape", "enter")
        def insert_newline(event: KeyPressEvent) -> None:
            event.current_buffer.insert_text("\n")

        self._session: PromptSession[str] = PromptSession(
            history=history,
            completer=WordCompleter(COMMANDS, sentence=True),
            complete_while_typing=False,
            enable_open_in_editor=False,
            key_bindings=bindings,
            multiline=True,
            prompt_continuation="... ",
        )
        self._queue_session: PromptSession[str] | None = None

    async def read(self, prompt: str) -> str:
        return await self._session.prompt_async(prompt)

    def refresh_queue(self) -> None:
        if self._queue_session is not None:
            self._queue_session.app.invalidate()

    async def read_queue(
        self,
        prompt: str,
        queue: MessageQueue,
        *,
        running: bool,
        steer: Callable[[QueuedMessage], None],
        cancel_run: Callable[[], None],
    ) -> str:
        bindings = KeyBindings()
        focused: QueuedMessage | None = None

        def visible() -> list[QueuedMessage]:
            return [item for item in queue.items if item is not queue.editing]

        def set_text(event: KeyPressEvent, value: str) -> None:
            event.current_buffer.set_document(Document(value, len(value)))

        def end_edit(event: KeyPressEvent) -> None:
            queue.editing = None
            set_text(event, queue.held_draft)
            queue.held_draft = ""
            if not running:
                event.app.exit(result="")

        @bindings.add("enter", eager=True)
        @bindings.add("c-j", eager=True)
        def submit(event: KeyPressEvent) -> None:
            if focused in visible():
                return
            value = event.current_buffer.text.strip()
            if not value:
                return
            if queue.editing is not None:
                queue.editing.update_text(value)
                if not running:
                    queue.auto_advance = True
                end_edit(event)
            elif not running:
                if not queue.full or value.startswith("/"):
                    event.current_buffer.validate_and_handle()
            elif value.split(maxsplit=1)[0] not in COMMANDS and queue.enqueue(value):
                set_text(event, "")
            event.app.invalidate()

        @bindings.add("escape", "enter")
        def newline(event: KeyPressEvent) -> None:
            event.current_buffer.insert_text("\n")

        @bindings.add("f6", eager=True)
        def toggle_queue(event: KeyPressEvent) -> None:
            nonlocal focused
            rows = visible()
            focused = rows[0] if rows and focused not in rows else None
            event.app.invalidate()

        in_queue = Condition(lambda: focused in visible())

        def move(event: KeyPressEvent, direction: int) -> None:
            nonlocal focused
            rows = visible()
            if focused in rows:
                focused = rows[(rows.index(focused) + direction) % len(rows)]
                event.app.invalidate()

        @bindings.add("up", filter=in_queue, eager=True)
        def up(event: KeyPressEvent) -> None:
            move(event, -1)

        @bindings.add("down", filter=in_queue, eager=True)
        def down(event: KeyPressEvent) -> None:
            move(event, 1)

        @bindings.add("e", filter=in_queue, eager=True)
        @bindings.add("E", filter=in_queue, eager=True)
        def edit(event: KeyPressEvent) -> None:
            nonlocal focused
            if (
                focused is None
                or focused.sending
                or focused.steering_run
                or queue.editing is not None
            ):
                return
            queue.editing, queue.held_draft = focused, event.current_buffer.text
            set_text(event, focused.text)
            focused = None
            event.app.invalidate()

        @bindings.add("s", filter=in_queue, eager=True)
        @bindings.add("S", filter=in_queue, eager=True)
        def send_now(event: KeyPressEvent) -> None:
            nonlocal focused
            if focused is None or focused.sending or focused.steering_run:
                return
            if running:
                steer(focused)
            else:
                queue.preferred = focused
                event.app.exit(result="")
            focused = None
            event.app.invalidate()

        @bindings.add(
            "escape", filter=Condition(lambda: focused in visible() or queue.editing is not None)
        )
        def escape(event: KeyPressEvent) -> None:
            nonlocal focused
            if focused in visible():
                focused = None
            else:
                end_edit(event)
            event.app.invalidate()

        @bindings.add("c-c", filter=Condition(lambda: running), eager=True)
        def cancel(event: KeyPressEvent) -> None:
            cancel_run()
            event.app.invalidate()

        def show_prompt() -> FormattedText:
            rows = visible()
            width = session.app.output.get_size().columns
            lines: list[tuple[str, str]] = []
            for item in rows:
                status = (
                    "Sending…" if item.sending else "Steering…" if item.steering_run else "Queued"
                )
                line = f"{status}  {' '.join(_terminal_text(item.text).split())}"
                lines.append(
                    ("reverse" if item is focused else "", _truncate(line, width - 1) + "\n")
                )
            if focused in rows:
                hint = "↑ ↓ Select · E Edit · S Send now · Esc Back"
            elif queue.editing is not None:
                hint = "Editing queued message · Enter Save · Esc Cancel"
            elif queue.full:
                hint = "Queue full (3/3) · F6 Queue actions"
            elif running or rows:
                hint = "Enter Queue · F6 Queue actions" if rows else "Enter Queue"
            else:
                hint = ""
            if hint:
                lines.append(("", _truncate(hint, width - 1) + "\n"))
            lines.append(("", prompt))
            return FormattedText(lines)

        session: PromptSession[str] = PromptSession(
            key_bindings=bindings,
            multiline=True,
            prompt_continuation="... ",
            history=None if running else self._session.history,
        )

        def remember_draft(buffer: Buffer) -> None:
            queue.draft = buffer.text

        session.default_buffer.on_text_changed += remember_draft
        self._queue_session = session
        try:
            return await session.prompt_async(show_prompt, default=queue.draft)
        finally:
            self._queue_session = None

    async def read_human_input(self, question: HumanPrompt) -> HumanAnswer:
        selected: int | None = None
        bindings = KeyBindings()

        def move(event: KeyPressEvent, direction: int) -> None:
            nonlocal selected
            count = len(question.options)
            if selected is None:
                selected = 0 if direction > 0 else count - 1
            else:
                selected = (selected + direction) % count
            event.app.invalidate()

        @bindings.add("up", eager=True)
        def up(event: KeyPressEvent) -> None:
            move(event, -1)

        @bindings.add("down", eager=True)
        def down(event: KeyPressEvent) -> None:
            move(event, 1)

        @bindings.add("enter", eager=True)
        @bindings.add("c-j", eager=True)
        def submit(event: KeyPressEvent) -> None:
            if selected is not None or 0 < len(event.current_buffer.text.strip()) <= 2000:
                event.app.exit(result=event.current_buffer.text)

        def show_prompt() -> FormattedText:
            lines = [("bold", f"{_terminal_text(question.question)}\n")]
            if question.details:
                details = json.dumps(question.details, indent=2, ensure_ascii=False)
                lines.append(("", f"{details}\n"))
            for index, option in enumerate(question.options):
                active = index == selected
                marker = "❯" if active else " "
                lines.append(
                    (
                        "reverse" if active else "",
                        f" {marker} {index + 1}. {_terminal_text(option)}\n",
                    )
                )
            lines.append(("", f"{question.index}/{question.total}  ↑ ↓ Navigate · Enter Send\n❯ "))
            return FormattedText(lines)

        session: PromptSession[str] = PromptSession(
            key_bindings=bindings,
            placeholder="or enter a custom value",
        )

        def select_custom() -> None:
            nonlocal selected
            selected = None

        session.default_buffer.on_text_changed += lambda _: select_custom()
        while True:
            value = await session.prompt_async(show_prompt)
            if selected is not None:
                return HumanAnswer(option=selected)
            if 0 < len(value.strip()) <= 2000:
                return HumanAnswer(custom=value)


def _terminal_text(value: str) -> str:
    return "".join(char if char.isprintable() else " " for char in value)


def _truncate(value: str, width: int) -> str:
    if width < 1:
        return ""
    if get_cwidth(value) <= width:
        return value
    result = []
    limit = width - 1
    for char in value:
        limit -= get_cwidth(char)
        if limit < 0:
            break
        result.append(char)
    return "".join(result) + "…"

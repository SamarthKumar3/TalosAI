from __future__ import annotations

import getpass
import json
import os
import subprocess
from collections.abc import Mapping
from pathlib import Path

from prompt_toolkit import PromptSession
from prompt_toolkit.completion import WordCompleter
from prompt_toolkit.formatted_text import FormattedText
from prompt_toolkit.history import FileHistory, History, InMemoryHistory
from prompt_toolkit.key_binding import KeyBindings
from prompt_toolkit.key_binding.key_processor import KeyPressEvent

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

    async def read(self, prompt: str) -> str:
        return await self._session.prompt_async(prompt)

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

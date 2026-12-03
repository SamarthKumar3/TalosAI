from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from talos.errors import TalosError

ASK_USER = "ask_user"


class HumanInputError(TalosError):
    code = "invalid_human_input"


class HumanInputConflict(TalosError):
    code = "human_input_conflict"


class Question(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    question: str = Field(min_length=1, max_length=300)
    options: list[str] = Field(min_length=2, max_length=6)

    @field_validator("options")
    @classmethod
    def validate_options(cls, options: list[str]) -> list[str]:
        if any(not item or len(item) > 160 for item in options):
            raise ValueError("Options must contain 1 to 160 characters")
        if len({item.casefold() for item in options}) != len(options):
            raise ValueError("Options must be distinct")
        return options


class Questions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    questions: list[Question] = Field(min_length=1, max_length=5)


ASK_USER_SPEC = {
    "type": "function",
    "function": {
        "name": ASK_USER,
        "description": (
            "Ask the user to choose when a decision or missing detail is needed to continue. "
            "Group related questions into one call. Supply distinct options and avoid asking for "
            "passwords or secrets. Talos provides a free-text choice automatically."
        ),
        "parameters": Questions.model_json_schema(),
    },
}


class HumanAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    option: int | None = Field(default=None, ge=0)
    custom: str | None = Field(default=None, min_length=1, max_length=2000)

    @model_validator(mode="after")
    def validate_answer(self) -> HumanAnswer:
        if (self.option is None) == (self.custom is None):
            raise ValueError("Choose an option or enter a custom value")
        return self


class HumanPrompt(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()))
    kind: Literal["question", "approval"]
    question: str
    options: list[str]
    index: int = 1
    total: int = 1
    tool: str | None = None
    details: dict[str, Any] | None = None

    def answer(self, decision: HumanAnswer) -> str:
        if decision.custom is not None:
            return decision.custom
        if decision.option is None or decision.option >= len(self.options):
            raise HumanInputError("That option is unavailable")
        return self.options[decision.option]


def parse_questions(arguments: Mapping[str, Any]) -> list[Question]:
    try:
        return Questions.model_validate(arguments).questions
    except ValidationError as exc:
        raise HumanInputError("Talos generated an invalid set of questions") from exc

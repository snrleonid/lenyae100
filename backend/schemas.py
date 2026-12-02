from pydantic import BaseModel, Field, field_validator

ALLOWED_AVATARS = {"🕵️", "🦊", "🐼", "🐱", "🦉", "🐸", "🐯", "🐧"}


class RegisterInput(BaseModel):
    login: str = Field(min_length=3, max_length=190)
    nickname: str = Field(min_length=2, max_length=24)
    password: str = Field(min_length=10, max_length=128)
    avatar: str = "🕵️"
    policy_accepted: bool
    guardian_acknowledged: bool

    @field_validator("login")
    @classmethod
    def clean_login(cls, value: str) -> str:
        value = value.strip().lower()
        if any(ch.isspace() for ch in value):
            raise ValueError("Логин не должен содержать пробелы")
        if len(value) < 3:
            raise ValueError("Логин должен содержать не менее 3 символов")
        return value

    @field_validator("nickname")
    @classmethod
    def clean_nickname(cls, value: str) -> str:
        value = " ".join(value.strip().split())
        if len(value) < 2:
            raise ValueError("Никнейм должен содержать не менее 2 символов")
        return value

    @field_validator("avatar")
    @classmethod
    def validate_avatar(cls, value: str) -> str:
        if value not in ALLOWED_AVATARS:
            raise ValueError("Выбери аватар из списка")
        return value


class LoginInput(BaseModel):
    login: str = Field(min_length=3, max_length=190)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("login")
    @classmethod
    def clean_login(cls, value: str) -> str:
        return value.strip().lower()


class AnswerInput(BaseModel):
    quest_id: str = Field(min_length=1, max_length=40)
    question_id: str = Field(min_length=1, max_length=40)
    selected_index: int = Field(ge=0, le=3)


class ScamChoiceInput(BaseModel):
    card_id: str = Field(min_length=1, max_length=40)
    choice: str = Field(pattern="^(safe|scam)$")


class TrainerResultInput(BaseModel):
    mode: str = Field(pattern="^(budget|scam)$")
    budget_allocations: dict[str, int] | None = None
    scenario_id: str | None = Field(default=None, max_length=40)
    goal_id: str | None = Field(default=None, max_length=40)
    income: int | None = Field(default=None, ge=0, le=200000)
    housing_cost: int | None = Field(default=None, ge=0, le=100000)
    event_id: str | None = Field(default=None, max_length=40)
    event_cost: int | None = Field(default=None, ge=0, le=30000)
    scam_answers: list[ScamChoiceInput] = Field(default_factory=list, max_length=8)


class ProgressSyncInput(BaseModel):
    answers: list[AnswerInput] = Field(default_factory=list, max_length=200)
    favorites: list[str] = Field(default_factory=list, max_length=100)
    read_facts: list[str] = Field(default_factory=list, max_length=100)
    fact_bonus_claimed: bool = False
    trainer_results: list[TrainerResultInput] = Field(default_factory=list, max_length=10)


class FactReadInput(BaseModel):
    fact_id: str = Field(min_length=1, max_length=40)

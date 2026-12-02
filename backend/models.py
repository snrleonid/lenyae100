from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, JSON, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .database import Base


def utc_now():
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    login: Mapped[str] = mapped_column(String(190), unique=True, index=True, nullable=False)
    nickname: Mapped[str] = mapped_column(String(32), nullable=False)
    avatar: Mapped[str] = mapped_column(String(16), nullable=False, default="🕵️")
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    policy_version: Mapped[str] = mapped_column(String(32), nullable=False)
    consent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    token_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)

    progress: Mapped["Progress"] = relationship(back_populates="user", cascade="all, delete-orphan", uselist=False)


class Progress(Base):
    __tablename__ = "progress"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), unique=True, nullable=False)
    extra_xp: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    extra_coins: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    streak: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_active_date: Mapped[str | None] = mapped_column(String(10), nullable=True)
    last_fact_date: Mapped[str | None] = mapped_column(String(10), nullable=True)
    answers: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    favorites: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    read_facts: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    trainer_rewards: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    user: Mapped[User] = relationship(back_populates="progress")

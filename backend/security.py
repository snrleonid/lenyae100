import os
from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher

PASSWORD_HASHER = PasswordHasher()
JWT_ALGORITHM = "HS256"
SESSION_COOKIE = "fd_session"
SESSION_DAYS = 7


def get_secret() -> str:
    secret = os.getenv("SESSION_SECRET", "")
    environment = os.getenv("APP_ENV", "development").lower()
    if environment == "production" and len(secret) < 40:
        raise RuntimeError("В production задайте SESSION_SECRET длиной не менее 40 символов.")
    if not secret:
        # Локальный секрет допустим только для запуска на своём компьютере.
        secret = "local-only-change-this-secret-before-deploy-7f38c9a2"
    return secret


def hash_password(password: str) -> str:
    return PASSWORD_HASHER.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return PASSWORD_HASHER.verify(password_hash, password)
    except Exception:
        return False


def create_access_token(user_id: int, token_version: int) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "ver": token_version,
        "iat": now,
        "exp": now + timedelta(days=SESSION_DAYS),
    }
    return jwt.encode(payload, get_secret(), algorithm=JWT_ALGORITHM)


def decode_access_token(token: str) -> dict | None:
    try:
        return jwt.decode(token, get_secret(), algorithms=[JWT_ALGORITHM])
    except jwt.PyJWTError:
        return None

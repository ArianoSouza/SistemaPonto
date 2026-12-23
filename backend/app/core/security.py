import hashlib
import hmac
import secrets
import uuid
from datetime import timedelta
from typing import Any

import jwt
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher

from app.core.config import settings
from app.core.timezone import now_utc

password_hasher = PasswordHash((Argon2Hasher(),))


def hash_secret(plain_value: str) -> str:
    """Gera hash Argon2id seguro para senhas e PINs."""
    return password_hasher.hash(plain_value)


def verify_secret(plain_value: str, hashed_value: str | None) -> bool:
    """Valida senha ou PIN contra hash Argon2id."""
    if not hashed_value:
        return False
    try:
        return password_hasher.verify(plain_value, hashed_value)
    except Exception:
        return False


def hash_token(raw_token: str) -> str:
    """Hash SHA-256 deterministico para armazenar refresh tokens no banco."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def compute_pin_lookup_hash(organization_id: uuid.UUID, pin: str) -> str:
    """
    HMAC-SHA256 deterministico por organizacao para identificar o usuario pelo PIN
    em O(1) sem expor o PIN em texto puro (a verificacao criptografica Argon2id continua ativa).
    """
    msg = f"{organization_id}:{pin}".encode("utf-8")
    return hmac.new(settings.jwt_secret_key.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def generate_refresh_token() -> str:
    """Gera refresh token opaco com alta entropia."""
    return secrets.token_urlsafe(64)


def create_access_token(
    *,
    user_id: uuid.UUID,
    role: str,
    organization_id: uuid.UUID | None,
    expires_delta: timedelta | None = None,
) -> tuple[str, int]:
    """Cria JWT curto contendo sub, role e org_id autoritativos."""
    issued_at = now_utc()
    delta = expires_delta or timedelta(minutes=settings.jwt_access_token_expire_minutes)
    expires_at = issued_at + delta

    payload: dict[str, Any] = {
        "sub": str(user_id),
        "role": role,
        "org_id": str(organization_id) if organization_id is not None else None,
        "type": "access",
        "iat": int(issued_at.timestamp()),
        "exp": int(expires_at.timestamp()),
        "jti": str(uuid.uuid4()),
    }
    token = jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)
    return token, int(delta.total_seconds())


def decode_access_token(token: str) -> dict[str, Any]:
    payload = jwt.decode(
        token,
        settings.jwt_secret_key,
        algorithms=[settings.jwt_algorithm],
        options={"require": ["sub", "role", "type", "exp", "iat"]},
    )
    if payload.get("type") != "access":
        raise jwt.InvalidTokenError("Tipo de token invalido.")
    return payload


def create_facial_confirmation_token(
    *,
    organization_id: uuid.UUID,
    totem_user_id: uuid.UUID,
    target_user_id: uuid.UUID,
    confidence: str,
    expires_seconds: int = 90,
) -> str:
    """
    Token curto e assinado retornado por /punches/totem/identify-facial para vincular
    a tela de confirmacao do Totem a batida final sem precisar reenviar a foto.
    """
    issued_at = now_utc()
    expires_at = issued_at + timedelta(seconds=expires_seconds)
    payload: dict[str, Any] = {
        "type": "facial_confirm",
        "org_id": str(organization_id),
        "totem_id": str(totem_user_id),
        "target_user_id": str(target_user_id),
        "confidence": confidence,
        "iat": int(issued_at.timestamp()),
        "exp": int(expires_at.timestamp()),
        "jti": str(uuid.uuid4()),
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)


def decode_facial_confirmation_token(token: str) -> dict[str, Any]:
    payload = jwt.decode(
        token,
        settings.jwt_secret_key,
        algorithms=[settings.jwt_algorithm],
        options={"require": ["type", "org_id", "totem_id", "target_user_id", "confidence", "exp", "iat"]},
    )
    if payload.get("type") != "facial_confirm":
        raise jwt.InvalidTokenError("Tipo de token de confirmacao facial invalido.")
    return payload

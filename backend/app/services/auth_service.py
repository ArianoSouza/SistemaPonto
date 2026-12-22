import uuid
from datetime import timedelta

from fastapi import HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import (
    create_access_token,
    generate_refresh_token,
    hash_token,
    verify_secret,
)
from app.core.timezone import now_utc
from app.models.enums import UserRole
from app.models.organization import Organization
from app.models.user import RefreshToken, User
from app.services.audit_service import record_audit_log


async def authenticate_user(
    db: AsyncSession,
    *,
    email: str,
    password: str,
    ip_address: str | None = None,
) -> User:
    normalized_email = email.strip().lower()
    result = await db.execute(select(User).where(User.email == normalized_email))
    user = result.scalar_one_or_none()

    if user is None or not verify_secret(password, user.password_hash):
        await record_audit_log(
            db,
            action="AUTH_LOGIN_FAILED",
            entity_type="user",
            organization_id=user.organization_id if user else None,
            actor_user_id=user.id if user else None,
            entity_id=user.id if user else None,
            new_values={"email": normalized_email},
            ip_address=ip_address,
        )
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="E-mail ou senha invalidos.",
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Usuario desativado.",
        )

    if user.role != UserRole.ADM_MASTER:
        org_res = await db.execute(select(Organization).where(Organization.id == user.organization_id))
        org = org_res.scalar_one_or_none()
        if org is None or not org.is_active:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Organizacao suspensa ou inativa.",
            )

    return user


async def issue_session_tokens(
    db: AsyncSession,
    *,
    user: User,
    ip_address: str | None = None,
    user_agent: str | None = None,
    family_id: uuid.UUID | None = None,
) -> tuple[str, int, str, RefreshToken]:
    access_token, expires_in = create_access_token(
        user_id=user.id,
        role=user.role.value,
        organization_id=user.organization_id,
    )
    raw_refresh = generate_refresh_token()
    refresh_row = RefreshToken(
        user_id=user.id,
        family_id=family_id or uuid.uuid4(),
        token_hash=hash_token(raw_refresh),
        expires_at=now_utc() + timedelta(days=settings.jwt_refresh_token_expire_days),
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.add(refresh_row)
    await db.flush()
    return access_token, expires_in, raw_refresh, refresh_row


async def rotate_refresh_token(
    db: AsyncSession,
    *,
    raw_refresh_token: str,
    ip_address: str | None = None,
    user_agent: str | None = None,
) -> tuple[str, int, str, User]:
    token_hash = hash_token(raw_refresh_token)
    result = await db.execute(select(RefreshToken).where(RefreshToken.token_hash == token_hash))
    existing = result.scalar_one_or_none()

    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token invalido.",
        )

    current_time = now_utc()

    # Deteccao de reuso de refresh token ja revogado/rotacionado -> revoga toda a familia!
    if existing.revoked_at is not None:
        await db.execute(
            update(RefreshToken)
            .where(RefreshToken.family_id == existing.family_id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=current_time)
        )
        await record_audit_log(
            db,
            action="AUTH_REFRESH_REUSE_DETECTED",
            entity_type="refresh_token",
            actor_user_id=existing.user_id,
            entity_id=existing.id,
            new_values={"family_id": str(existing.family_id)},
            ip_address=ip_address,
        )
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessao revogada por seguranca. Faca login novamente.",
        )

    if existing.expires_at <= current_time:
        existing.revoked_at = current_time
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token expirado.",
        )

    user_res = await db.execute(select(User).where(User.id == existing.user_id))
    user = user_res.scalar_one_or_none()
    if user is None or not user.is_active:
        existing.revoked_at = current_time
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Usuario inativo.",
        )

    if user.role != UserRole.ADM_MASTER:
        org_res = await db.execute(select(Organization.is_active).where(Organization.id == user.organization_id))
        if not org_res.scalar_one_or_none():
            existing.revoked_at = current_time
            await db.commit()
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Organizacao suspensa ou inativa.",
            )

    access_token, expires_in, new_raw_refresh, new_row = await issue_session_tokens(
        db,
        user=user,
        ip_address=ip_address,
        user_agent=user_agent,
        family_id=existing.family_id,
    )
    existing.revoked_at = current_time
    existing.replaced_by_id = new_row.id
    await db.commit()
    return access_token, expires_in, new_raw_refresh, user


async def revoke_refresh_token(
    db: AsyncSession,
    *,
    raw_refresh_token: str | None,
) -> None:
    if not raw_refresh_token:
        return
    token_hash = hash_token(raw_refresh_token)
    result = await db.execute(select(RefreshToken).where(RefreshToken.token_hash == token_hash))
    existing = result.scalar_one_or_none()
    if existing and existing.revoked_at is None:
        existing.revoked_at = now_utc()
        await db.commit()

import uuid

from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import compute_pin_lookup_hash, hash_secret
from app.core.timezone import now_utc
from app.models.enums import UserRole
from app.models.organization import Organization
from app.models.user import User
from app.schemas.user import UserCreate, UserUpdate
from app.services.audit_service import record_audit_log


async def create_org_user(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    payload: UserCreate,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> User:
    org_res = await db.execute(select(Organization).where(Organization.id == organization_id))
    org = org_res.scalar_one_or_none()
    if org is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organizacao nao encontrada.")

    user = User(
        organization_id=organization_id,
        full_name=payload.full_name.strip(),
        email=payload.email.strip().lower(),
        employee_code=payload.employee_code.strip() if payload.employee_code else None,
        password_hash=hash_secret(payload.password),
        pin_hash=hash_secret(payload.pin) if payload.pin else None,
        pin_lookup_hash=(
            compute_pin_lookup_hash(organization_id, payload.pin) if payload.pin else None
        ),
        role=payload.role,
        is_active=True,
    )
    db.add(user)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        err_msg = str(exc.orig) if exc.orig else ""
        if "uq_users_org_pin_lookup_hash" in err_msg:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Este PIN ja esta em uso por outro colaborador desta organizacao.",
            ) from exc
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="E-mail ou matricula ja cadastrados.",
        ) from exc

    await record_audit_log(
        db,
        action="USER_CREATED",
        entity_type="user",
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        entity_id=user.id,
        new_values={
            "full_name": user.full_name,
            "email": user.email,
            "employee_code": user.employee_code,
            "role": user.role.value,
            "has_pin": bool(user.pin_hash),
        },
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(user)
    return user


async def list_org_users(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    role: UserRole | None = None,
    is_active: bool | None = None,
    search: str | None = None,
) -> list[User]:
    stmt = select(User).where(User.organization_id == organization_id)
    if role is not None:
        stmt = stmt.where(User.role == role)
    if is_active is not None:
        stmt = stmt.where(User.is_active == is_active)
    if search and search.strip():
        pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                User.full_name.ilike(pattern),
                User.email.ilike(pattern),
                User.employee_code.ilike(pattern),
            )
        )
    stmt = stmt.order_by(User.full_name.asc())
    result = await db.execute(stmt)
    return list(result.scalars().all())


async def get_org_user_or_404(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    organization_id: uuid.UUID | None,
) -> User:
    stmt = select(User).where(User.id == user_id)
    if organization_id is not None:
        stmt = stmt.where(User.organization_id == organization_id)
    result = await db.execute(stmt)
    user = result.scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuario nao encontrado.")
    return user


async def update_org_user(
    db: AsyncSession,
    *,
    user: User,
    payload: UserUpdate,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> User:
    if payload.is_active is False and user.id == actor_user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nao e permitido desativar o proprio usuario.",
        )

    old_values = {
        "full_name": user.full_name,
        "email": user.email,
        "employee_code": user.employee_code,
        "role": user.role.value,
        "is_active": user.is_active,
        "has_pin": bool(user.pin_hash),
    }

    updates = payload.model_dump(exclude_unset=True)
    if "full_name" in updates and updates["full_name"] is not None:
        user.full_name = updates["full_name"].strip()
    if "email" in updates and updates["email"] is not None:
        user.email = updates["email"].strip().lower()
    if "employee_code" in updates:
        val = updates["employee_code"]
        user.employee_code = val.strip() if isinstance(val, str) else None
    if "password" in updates and updates["password"] is not None:
        user.password_hash = hash_secret(updates["password"])
    if "pin" in updates and updates["pin"] is not None:
        user.pin_hash = hash_secret(updates["pin"])
        user.pin_lookup_hash = (
            compute_pin_lookup_hash(user.organization_id, updates["pin"])
            if user.organization_id is not None
            else None
        )
    if "role" in updates and updates["role"] is not None:
        user.role = updates["role"]
    if "is_active" in updates and updates["is_active"] is not None:
        user.is_active = updates["is_active"]

    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        err_msg = str(exc.orig) if exc.orig else ""
        if "uq_users_org_pin_lookup_hash" in err_msg:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Este PIN ja esta em uso por outro colaborador desta organizacao.",
            ) from exc
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="E-mail ou matricula ja cadastrados.",
        ) from exc

    new_values = {
        "full_name": user.full_name,
        "email": user.email,
        "employee_code": user.employee_code,
        "role": user.role.value,
        "is_active": user.is_active,
        "has_pin": bool(user.pin_hash),
        "password_changed": "password" in updates and updates["password"] is not None,
        "pin_changed": "pin" in updates and updates["pin"] is not None,
    }
    await record_audit_log(
        db,
        action="USER_UPDATED",
        entity_type="user",
        organization_id=user.organization_id,
        actor_user_id=actor_user_id,
        entity_id=user.id,
        old_values=old_values,
        new_values=new_values,
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(user)
    return user


async def record_biometric_consent(
    db: AsyncSession,
    *,
    user: User,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> User:
    user.biometric_consent_at = now_utc()
    await record_audit_log(
        db,
        action="BIOMETRIC_CONSENT_RECORDED",
        entity_type="user",
        organization_id=user.organization_id,
        actor_user_id=actor_user_id,
        entity_id=user.id,
        new_values={"biometric_consent_at": user.biometric_consent_at.isoformat()},
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(user)
    return user

import uuid
from collections.abc import Callable
from dataclasses import dataclass

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import decode_access_token
from app.db.session import get_db
from app.models.enums import UserRole
from app.models.organization import Organization
from app.models.user import User

bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class TenantContext:
    user_id: uuid.UUID
    organization_id: uuid.UUID | None
    role: UserRole
    email: str
    full_name: str


def get_client_ip(request: Request) -> str | None:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else None


async def get_current_tenant_context(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
) -> TenantContext:
    """
    Dependencia central de autenticacao e isolamento multi-tenant.
    Extrai user_id, role e organization_id estritamente do JWT assinado
    e confirma no banco que usuario e organizacao permanecem ativos.
    """
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Autenticacao obrigatoria.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    try:
        payload = decode_access_token(credentials.credentials)
        user_id = uuid.UUID(payload["sub"])
        token_role = UserRole(payload["role"])
        token_org_id = uuid.UUID(payload["org_id"]) if payload.get("org_id") else None
    except (jwt.PyJWTError, ValueError, KeyError):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token de acesso invalido ou expirado.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()
    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Usuario inativo ou inexistente.",
        )

    # Garante que claims do JWT batem com o estado persistido no banco
    if user.role != token_role or user.organization_id != token_org_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessao desatualizada. Faca login novamente.",
        )

    if user.role != UserRole.ADM_MASTER:
        if user.organization_id is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Usuario sem organizacao vinculada.",
            )
        org_result = await db.execute(
            select(Organization.is_active).where(Organization.id == user.organization_id)
        )
        org_active = org_result.scalar_one_or_none()
        if not org_active:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Organizacao suspensa ou inativa.",
            )

    return TenantContext(
        user_id=user.id,
        organization_id=user.organization_id,
        role=user.role,
        email=user.email,
        full_name=user.full_name,
    )


def require_roles(*allowed_roles: UserRole) -> Callable[..., TenantContext]:
    async def _dependency(
        ctx: TenantContext = Depends(get_current_tenant_context),
    ) -> TenantContext:
        if ctx.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Permissao insuficiente para esta operacao.",
            )
        return ctx

    return _dependency


require_master = require_roles(UserRole.ADM_MASTER)
require_org_admin = require_roles(UserRole.ADM, UserRole.ADM_MASTER)
require_tenant_user = require_roles(UserRole.ADM, UserRole.FUNCIONARIO)
require_punch_actor = require_roles(UserRole.ADM, UserRole.FUNCIONARIO, UserRole.TOTEM)

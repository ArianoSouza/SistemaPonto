from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.deps import TenantContext, get_client_ip, get_current_tenant_context
from app.core.rate_limit import limiter
from app.db.session import get_db
from app.models.enums import UserRole
from app.models.user import User
from app.schemas.auth import (
    AuthenticatedUserResponse,
    LoginRequest,
    RefreshRequest,
    TokenResponse,
)
from app.schemas.common import MessageResponse
from app.services.audit_service import record_audit_log
from app.services.auth_service import (
    authenticate_user,
    issue_session_tokens,
    revoke_refresh_token,
    rotate_refresh_token,
)

router = APIRouter(prefix="/auth", tags=["auth"])


def _is_mobile_totem_client(request: Request, user: User) -> bool:
    return (
        user.role == UserRole.TOTEM
        and request.headers.get("x-client-type", "").strip().lower() == "mobile-totem"
    )


def _set_refresh_cookie(response: Response, raw_refresh_token: str) -> None:
    response.set_cookie(
        key=settings.refresh_cookie_name,
        value=raw_refresh_token,
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
        domain=settings.cookie_domain,
        max_age=settings.jwt_refresh_token_expire_days * 24 * 60 * 60,
        path="/api/v1/auth",
    )


def _clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(
        key=settings.refresh_cookie_name,
        domain=settings.cookie_domain,
        path="/api/v1/auth",
    )


@router.post("/login", response_model=TokenResponse)
@limiter.limit(settings.rate_limit_login)
async def login(
    request: Request,
    response: Response,
    payload: LoginRequest,
    db: AsyncSession = Depends(get_db),
) -> TokenResponse:
    ip = get_client_ip(request)
    user_agent = request.headers.get("user-agent")

    user = await authenticate_user(db, email=payload.email, password=payload.password, ip_address=ip)
    access_token, expires_in, raw_refresh, _ = await issue_session_tokens(
        db,
        user=user,
        ip_address=ip,
        user_agent=user_agent,
    )
    await record_audit_log(
        db,
        action="AUTH_LOGIN_SUCCESS",
        entity_type="user",
        organization_id=user.organization_id,
        actor_user_id=user.id,
        entity_id=user.id,
        ip_address=ip,
    )
    await db.commit()

    _set_refresh_cookie(response, raw_refresh)
    return TokenResponse(
        access_token=access_token,
        expires_in=expires_in,
        user=AuthenticatedUserResponse.model_validate(user),
        refresh_token=raw_refresh if _is_mobile_totem_client(request, user) else None,
    )


@router.post("/refresh", response_model=TokenResponse)
async def refresh_session(
    request: Request,
    response: Response,
    payload: RefreshRequest | None = Body(default=None),
    db: AsyncSession = Depends(get_db),
) -> TokenResponse:
    raw_refresh = request.cookies.get(settings.refresh_cookie_name)
    if not raw_refresh and payload is not None:
        raw_refresh = payload.refresh_token
    if not raw_refresh:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token ausente.",
        )

    access_token, expires_in, new_raw_refresh, user = await rotate_refresh_token(
        db,
        raw_refresh_token=raw_refresh,
        ip_address=get_client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )
    _set_refresh_cookie(response, new_raw_refresh)
    return TokenResponse(
        access_token=access_token,
        expires_in=expires_in,
        user=AuthenticatedUserResponse.model_validate(user),
        refresh_token=new_raw_refresh if _is_mobile_totem_client(request, user) else None,
    )


@router.post("/logout", response_model=MessageResponse)
async def logout(
    request: Request,
    response: Response,
    payload: RefreshRequest | None = Body(default=None),
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    raw_refresh = request.cookies.get(settings.refresh_cookie_name)
    if not raw_refresh and payload is not None:
        raw_refresh = payload.refresh_token
    await revoke_refresh_token(db, raw_refresh_token=raw_refresh)
    _clear_refresh_cookie(response)
    return MessageResponse(message="Sessao encerrada com sucesso.")


@router.get("/me", response_model=AuthenticatedUserResponse)
async def get_me(
    ctx: TenantContext = Depends(get_current_tenant_context),
    db: AsyncSession = Depends(get_db),
) -> AuthenticatedUserResponse:
    result = await db.execute(select(User).where(User.id == ctx.user_id))
    user = result.scalar_one()
    return AuthenticatedUserResponse.model_validate(user)

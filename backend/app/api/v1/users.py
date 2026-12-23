import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import (
    TenantContext,
    get_client_ip,
    get_current_tenant_context,
    require_roles,
)
from app.db.session import get_db
from app.models.enums import UserRole
from app.schemas.user import UserCreate, UserResponse, UserUpdate
from app.services.biometric_service import get_org_users_with_active_biometrics
from app.services.user_service import (
    create_org_user,
    get_org_user_or_404,
    list_org_users,
    record_biometric_consent,
    update_org_user,
)

router = APIRouter(prefix="/users", tags=["users"])


@router.post("", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def create_user(
    request: Request,
    payload: UserCreate,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> UserResponse:
    assert ctx.organization_id is not None
    user = await create_org_user(
        db,
        organization_id=ctx.organization_id,
        payload=payload,
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return UserResponse.from_orm_user(user)


@router.get("", response_model=list[UserResponse])
async def list_users(
    role: UserRole | None = Query(default=None),
    is_active: bool | None = Query(default=None),
    search: str | None = Query(default=None),
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> list[UserResponse]:
    assert ctx.organization_id is not None
    users = await list_org_users(
        db,
        organization_id=ctx.organization_id,
        role=role,
        is_active=is_active,
        search=search,
    )
    enrolled_ids = await get_org_users_with_active_biometrics(
        db, organization_id=ctx.organization_id
    )
    return [UserResponse.from_orm_user(u, has_biometrics=(u.id in enrolled_ids)) for u in users]


@router.get("/{user_id}", response_model=UserResponse)
async def get_user(
    user_id: uuid.UUID,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> UserResponse:
    assert ctx.organization_id is not None
    user = await get_org_user_or_404(db, user_id=user_id, organization_id=ctx.organization_id)
    enrolled_ids = await get_org_users_with_active_biometrics(
        db, organization_id=ctx.organization_id
    )
    return UserResponse.from_orm_user(user, has_biometrics=(user.id in enrolled_ids))


@router.patch("/{user_id}", response_model=UserResponse)
async def update_user(
    user_id: uuid.UUID,
    request: Request,
    payload: UserUpdate,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> UserResponse:
    user = await get_org_user_or_404(db, user_id=user_id, organization_id=ctx.organization_id)
    updated = await update_org_user(
        db,
        user=user,
        payload=payload,
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return UserResponse.from_orm_user(updated)


@router.post("/{user_id}/biometric-consent", response_model=UserResponse)
async def accept_biometric_consent(
    user_id: uuid.UUID,
    request: Request,
    ctx: TenantContext = Depends(get_current_tenant_context),
    db: AsyncSession = Depends(get_db),
) -> UserResponse:
    if ctx.role == UserRole.FUNCIONARIO and ctx.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Colaborador so pode registrar consentimento para si mesmo.",
        )

    org_scope = None if ctx.role == UserRole.ADM_MASTER else ctx.organization_id
    user = await get_org_user_or_404(db, user_id=user_id, organization_id=org_scope)
    updated = await record_biometric_consent(
        db,
        user=user,
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return UserResponse.from_orm_user(updated)

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import (
    TenantContext,
    get_client_ip,
    require_master,
    require_roles,
    require_tenant_user,
)
from app.db.session import get_db
from app.models.enums import UserRole
from app.models.organization import Organization
from app.models.user import User
from app.schemas.auth import AuthenticatedUserResponse
from app.schemas.organization import (
    OrganizationCreate,
    OrganizationMasterUpdate,
    OrganizationResponse,
    OrganizationUpdate,
)
from app.schemas.user import OrgAdminCreate, UserCreate, UserResponse
from app.services.audit_service import record_audit_log
from app.services.user_service import create_org_user, list_org_users

router = APIRouter(tags=["organizations"])


def _validate_merged_geofence(org: Organization) -> None:
    geo_fields = [org.geofence_lat, org.geofence_lng, org.geofence_radius_meters]
    if any(f is not None for f in geo_fields) and not all(f is not None for f in geo_fields):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Para configurar geofence, informe latitude, longitude e raio em metros.",
        )
    if org.geofence_enforce and not all(f is not None for f in geo_fields):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="geofence_enforce=true exige latitude, longitude e raio configurados.",
        )


@router.post(
    "/admin/organizations",
    response_model=OrganizationResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_organization(
    request: Request,
    payload: OrganizationCreate,
    ctx: TenantContext = Depends(require_master),
    db: AsyncSession = Depends(get_db),
) -> OrganizationResponse:
    org = Organization(
        name=payload.name.strip(),
        cnpj_or_doc=payload.cnpj_or_doc.strip(),
        timezone=payload.timezone,
        geofence_lat=payload.geofence_lat,
        geofence_lng=payload.geofence_lng,
        geofence_radius_meters=payload.geofence_radius_meters,
        geofence_enforce=payload.geofence_enforce,
        allow_pin_fallback=payload.allow_pin_fallback,
    )
    db.add(org)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ja existe uma organizacao com este CNPJ/documento.",
        ) from exc

    await record_audit_log(
        db,
        action="ORGANIZATION_CREATED",
        entity_type="organization",
        organization_id=org.id,
        actor_user_id=ctx.user_id,
        entity_id=org.id,
        new_values={"name": org.name, "cnpj_or_doc": org.cnpj_or_doc},
        ip_address=get_client_ip(request),
    )
    await db.commit()
    await db.refresh(org)
    return OrganizationResponse.model_validate(org)


@router.get("/admin/organizations", response_model=list[OrganizationResponse])
async def list_organizations(
    is_active: bool | None = Query(default=None),
    search: str | None = Query(default=None),
    ctx: TenantContext = Depends(require_master),
    db: AsyncSession = Depends(get_db),
) -> list[OrganizationResponse]:
    stmt = select(Organization)
    if is_active is not None:
        stmt = stmt.where(Organization.is_active == is_active)
    if search and search.strip():
        pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(Organization.name.ilike(pattern), Organization.cnpj_or_doc.ilike(pattern))
        )
    stmt = stmt.order_by(Organization.created_at.desc())
    result = await db.execute(stmt)
    return [OrganizationResponse.model_validate(org) for org in result.scalars().all()]


@router.get("/admin/organizations/{org_id}", response_model=OrganizationResponse)
async def get_organization_master(
    org_id: uuid.UUID,
    ctx: TenantContext = Depends(require_master),
    db: AsyncSession = Depends(get_db),
) -> OrganizationResponse:
    result = await db.execute(select(Organization).where(Organization.id == org_id))
    org = result.scalar_one_or_none()
    if org is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organizacao nao encontrada.")
    return OrganizationResponse.model_validate(org)


@router.patch("/admin/organizations/{org_id}", response_model=OrganizationResponse)
async def update_organization_master(
    org_id: uuid.UUID,
    request: Request,
    payload: OrganizationMasterUpdate,
    ctx: TenantContext = Depends(require_master),
    db: AsyncSession = Depends(get_db),
) -> OrganizationResponse:
    result = await db.execute(select(Organization).where(Organization.id == org_id))
    org = result.scalar_one_or_none()
    if org is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organizacao nao encontrada.")

    old_values = {
        "name": org.name,
        "cnpj_or_doc": org.cnpj_or_doc,
        "is_active": org.is_active,
        "geofence_enforce": org.geofence_enforce,
        "allow_pin_fallback": org.allow_pin_fallback,
    }

    updates = payload.model_dump(exclude_unset=True)
    for field, value in updates.items():
        if field in ("name", "cnpj_or_doc") and isinstance(value, str):
            value = value.strip()
        setattr(org, field, value)

    _validate_merged_geofence(org)

    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ja existe uma organizacao com este CNPJ/documento.",
        ) from exc

    await record_audit_log(
        db,
        action="ORGANIZATION_UPDATED",
        entity_type="organization",
        organization_id=org.id,
        actor_user_id=ctx.user_id,
        entity_id=org.id,
        old_values=old_values,
        new_values={
            "name": org.name,
            "cnpj_or_doc": org.cnpj_or_doc,
            "is_active": org.is_active,
            "geofence_enforce": org.geofence_enforce,
            "allow_pin_fallback": org.allow_pin_fallback,
        },
        ip_address=get_client_ip(request),
    )
    await db.commit()
    await db.refresh(org)
    return OrganizationResponse.model_validate(org)


@router.post(
    "/admin/organizations/{org_id}/admins",
    response_model=UserResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_organization_admin(
    org_id: uuid.UUID,
    request: Request,
    payload: OrgAdminCreate,
    ctx: TenantContext = Depends(require_master),
    db: AsyncSession = Depends(get_db),
) -> UserResponse:
    user = await create_org_user(
        db,
        organization_id=org_id,
        payload=UserCreate(
            full_name=payload.full_name,
            email=payload.email,
            employee_code=payload.employee_code,
            password=payload.password,
            pin=payload.pin,
            role=UserRole.ADM,
        ),
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return UserResponse.from_orm_user(user)


@router.get("/admin/organizations/{org_id}/users", response_model=list[UserResponse])
async def list_organization_users_master(
    org_id: uuid.UUID,
    role: UserRole | None = Query(default=None),
    is_active: bool | None = Query(default=None),
    search: str | None = Query(default=None),
    ctx: TenantContext = Depends(require_master),
    db: AsyncSession = Depends(get_db),
) -> list[UserResponse]:
    org_res = await db.execute(select(Organization.id).where(Organization.id == org_id))
    if org_res.scalar_one_or_none() is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organizacao nao encontrada.")
    users = await list_org_users(
        db,
        organization_id=org_id,
        role=role,
        is_active=is_active,
        search=search,
    )
    return [UserResponse.from_orm_user(u) for u in users]


@router.get("/organizations/current", response_model=OrganizationResponse)
async def get_current_organization(
    ctx: TenantContext = Depends(require_tenant_user),
    db: AsyncSession = Depends(get_db),
) -> OrganizationResponse:
    result = await db.execute(select(Organization).where(Organization.id == ctx.organization_id))
    org = result.scalar_one_or_none()
    if org is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organizacao nao encontrada.")
    return OrganizationResponse.model_validate(org)


@router.patch("/organizations/current", response_model=OrganizationResponse)
async def update_current_organization(
    request: Request,
    payload: OrganizationUpdate,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> OrganizationResponse:
    result = await db.execute(select(Organization).where(Organization.id == ctx.organization_id))
    org = result.scalar_one_or_none()
    if org is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organizacao nao encontrada.")

    old_values = {
        "name": org.name,
        "timezone": org.timezone,
        "geofence_lat": str(org.geofence_lat) if org.geofence_lat is not None else None,
        "geofence_lng": str(org.geofence_lng) if org.geofence_lng is not None else None,
        "geofence_radius_meters": org.geofence_radius_meters,
        "geofence_enforce": org.geofence_enforce,
        "allow_pin_fallback": org.allow_pin_fallback,
    }

    updates = payload.model_dump(exclude_unset=True)
    for field, value in updates.items():
        if field == "name" and isinstance(value, str):
            value = value.strip()
        setattr(org, field, value)

    _validate_merged_geofence(org)

    await record_audit_log(
        db,
        action="ORGANIZATION_SETTINGS_UPDATED",
        entity_type="organization",
        organization_id=org.id,
        actor_user_id=ctx.user_id,
        entity_id=org.id,
        old_values=old_values,
        new_values={
            "name": org.name,
            "timezone": org.timezone,
            "geofence_lat": str(org.geofence_lat) if org.geofence_lat is not None else None,
            "geofence_lng": str(org.geofence_lng) if org.geofence_lng is not None else None,
            "geofence_radius_meters": org.geofence_radius_meters,
            "geofence_enforce": org.geofence_enforce,
            "allow_pin_fallback": org.allow_pin_fallback,
        },
        ip_address=get_client_ip(request),
    )
    await db.commit()
    await db.refresh(org)
    return OrganizationResponse.model_validate(org)


@router.get("/organizations/current/users", response_model=list[AuthenticatedUserResponse])
async def list_current_org_users(
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> list[AuthenticatedUserResponse]:
    result = await db.execute(
        select(User)
        .where(User.organization_id == ctx.organization_id)
        .order_by(User.full_name.asc())
    )
    return [AuthenticatedUserResponse.model_validate(u) for u in result.scalars().all()]


@router.get("/organizations/current/users/{user_id}", response_model=AuthenticatedUserResponse)
async def get_current_org_user(
    user_id: uuid.UUID,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> AuthenticatedUserResponse:
    result = await db.execute(
        select(User).where(
            User.id == user_id,
            User.organization_id == ctx.organization_id,
        )
    )
    user = result.scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuario nao encontrado.")
    return AuthenticatedUserResponse.model_validate(user)

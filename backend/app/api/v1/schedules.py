import uuid
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import (
    TenantContext,
    get_client_ip,
    get_current_tenant_context,
    require_org_admin,
)
from app.db.session import get_db
from app.models.enums import UserRole
from app.models.organization import Organization
from app.schemas.schedule import WorkScheduleCreate, WorkScheduleResponse, WorkScheduleUpdate
from app.services.schedule_service import (
    create_work_schedule,
    get_active_schedule_for_date,
    list_user_schedules,
    update_work_schedule,
)
from app.services.user_service import get_org_user_or_404

router = APIRouter(tags=["schedules"])


@router.post(
    "/users/{user_id}/schedules",
    response_model=WorkScheduleResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_user_schedule(
    user_id: uuid.UUID,
    request: Request,
    payload: WorkScheduleCreate,
    ctx: TenantContext = Depends(require_org_admin),
    db: AsyncSession = Depends(get_db),
) -> WorkScheduleResponse:
    org_scope = None if ctx.role == UserRole.ADM_MASTER else ctx.organization_id
    user = await get_org_user_or_404(db, user_id=user_id, organization_id=org_scope)
    schedule = await create_work_schedule(
        db,
        user=user,
        payload=payload,
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return WorkScheduleResponse.model_validate(schedule)


@router.get("/users/{user_id}/schedules", response_model=list[WorkScheduleResponse])
async def get_user_schedules(
    user_id: uuid.UUID,
    ctx: TenantContext = Depends(get_current_tenant_context),
    db: AsyncSession = Depends(get_db),
) -> list[WorkScheduleResponse]:
    if ctx.role == UserRole.FUNCIONARIO and ctx.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Colaborador so pode consultar a propria jornada.",
        )

    org_scope = None if ctx.role == UserRole.ADM_MASTER else ctx.organization_id
    user = await get_org_user_or_404(db, user_id=user_id, organization_id=org_scope)
    if user.organization_id is None:
        return []

    schedules = await list_user_schedules(
        db,
        organization_id=user.organization_id,
        user_id=user.id,
    )
    return [WorkScheduleResponse.model_validate(s) for s in schedules]


@router.get("/users/{user_id}/schedules/active", response_model=WorkScheduleResponse)
async def get_user_active_schedule(
    user_id: uuid.UUID,
    on_date: date | None = Query(default=None, description="Data de referencia (YYYY-MM-DD)"),
    ctx: TenantContext = Depends(get_current_tenant_context),
    db: AsyncSession = Depends(get_db),
) -> WorkScheduleResponse:
    if ctx.role == UserRole.FUNCIONARIO and ctx.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Colaborador so pode consultar a propria jornada.",
        )

    org_scope = None if ctx.role == UserRole.ADM_MASTER else ctx.organization_id
    user = await get_org_user_or_404(db, user_id=user_id, organization_id=org_scope)
    if user.organization_id is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Jornada nao encontrada.")

    tz_res = await db.execute(select(Organization.timezone).where(Organization.id == user.organization_id))
    org_tz = tz_res.scalar_one_or_none()

    schedule = await get_active_schedule_for_date(
        db,
        organization_id=user.organization_id,
        user_id=user.id,
        on_date=on_date,
        tz_name=org_tz,
    )
    if schedule is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Nenhuma jornada vigente encontrada para esta data.",
        )
    return WorkScheduleResponse.model_validate(schedule)


@router.patch("/schedules/{schedule_id}", response_model=WorkScheduleResponse)
async def patch_schedule(
    schedule_id: uuid.UUID,
    request: Request,
    payload: WorkScheduleUpdate,
    ctx: TenantContext = Depends(require_org_admin),
    db: AsyncSession = Depends(get_db),
) -> WorkScheduleResponse:
    org_scope = None if ctx.role == UserRole.ADM_MASTER else ctx.organization_id
    schedule = await update_work_schedule(
        db,
        schedule_id=schedule_id,
        organization_id=org_scope,
        payload=payload,
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return WorkScheduleResponse.model_validate(schedule)

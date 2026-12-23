import uuid
from datetime import date

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import TenantContext, get_client_ip, require_roles
from app.core.timezone import now_local
from app.db.session import get_db
from app.models.enums import UserRole
from app.schemas.common import MessageResponse
from app.schemas.hr import (
    HolidayCreate,
    HolidayResponse,
    JustifiedAbsenceCreate,
    JustifiedAbsenceResponse,
    PayrollPeriodLockCreate,
    PayrollPeriodLockResponse,
)
from app.services.hr_service import (
    create_absence,
    create_holiday,
    delete_absence,
    delete_holiday,
    list_absences,
    list_holidays,
    list_period_locks,
    lock_payroll_period,
    seed_brazil_holidays_for_year,
    unlock_payroll_period,
)

router = APIRouter(prefix="/hr", tags=["hr"])


# --- Feriados ---


@router.get("/holidays", response_model=list[HolidayResponse])
async def get_holidays(
    year: int | None = Query(default=None, ge=2000, le=2100),
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> list[HolidayResponse]:
    assert ctx.organization_id is not None
    items = await list_holidays(db, organization_id=ctx.organization_id, year=year)
    return [HolidayResponse.model_validate(h) for h in items]


@router.post("/holidays", response_model=HolidayResponse, status_code=status.HTTP_201_CREATED)
async def post_holiday(
    request: Request,
    payload: HolidayCreate,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> HolidayResponse:
    assert ctx.organization_id is not None
    holiday = await create_holiday(
        db,
        organization_id=ctx.organization_id,
        actor_user_id=ctx.user_id,
        payload=payload,
        ip_address=get_client_ip(request),
    )
    return HolidayResponse.model_validate(holiday)


@router.post("/holidays/seed-brazil", response_model=MessageResponse)
async def post_seed_brazil_holidays(
    request: Request,
    year: int | None = Query(default=None, ge=2000, le=2100),
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    assert ctx.organization_id is not None
    target_year = year or now_local().date().year
    created = await seed_brazil_holidays_for_year(
        db,
        organization_id=ctx.organization_id,
        year=target_year,
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return MessageResponse(
        message=f"{created} feriado(s) nacional(is) de {target_year} importado(s)."
    )


@router.delete("/holidays/{holiday_id}", response_model=MessageResponse)
async def remove_holiday(
    holiday_id: uuid.UUID,
    request: Request,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    assert ctx.organization_id is not None
    await delete_holiday(
        db,
        organization_id=ctx.organization_id,
        holiday_id=holiday_id,
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return MessageResponse(message="Feriado removido e calculos do dia atualizados.")


# --- Abonos / Atestados / Ferias ---


@router.get("/absences", response_model=list[JustifiedAbsenceResponse])
async def get_absences(
    user_id: uuid.UUID | None = Query(default=None),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> list[JustifiedAbsenceResponse]:
    assert ctx.organization_id is not None
    items = await list_absences(
        db,
        organization_id=ctx.organization_id,
        user_id=user_id,
        start_date=start_date,
        end_date=end_date,
    )
    return [JustifiedAbsenceResponse(**item) for item in items]


@router.post(
    "/absences",
    response_model=JustifiedAbsenceResponse,
    status_code=status.HTTP_201_CREATED,
)
async def post_absence(
    request: Request,
    payload: JustifiedAbsenceCreate,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> JustifiedAbsenceResponse:
    assert ctx.organization_id is not None
    item = await create_absence(
        db,
        organization_id=ctx.organization_id,
        actor_user_id=ctx.user_id,
        payload=payload,
        ip_address=get_client_ip(request),
    )
    return JustifiedAbsenceResponse(**item)


@router.delete("/absences/{absence_id}", response_model=MessageResponse)
async def remove_absence(
    absence_id: uuid.UUID,
    request: Request,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    assert ctx.organization_id is not None
    await delete_absence(
        db,
        organization_id=ctx.organization_id,
        absence_id=absence_id,
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return MessageResponse(message="Abono removido e dias recalculados.")


# --- Fechamento de Competencia (Trava Mensal) ---


@router.get("/period-locks", response_model=list[PayrollPeriodLockResponse])
async def get_period_locks(
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> list[PayrollPeriodLockResponse]:
    assert ctx.organization_id is not None
    items = await list_period_locks(db, organization_id=ctx.organization_id)
    return [PayrollPeriodLockResponse(**item) for item in items]


@router.post(
    "/period-locks",
    response_model=PayrollPeriodLockResponse,
    status_code=status.HTTP_201_CREATED,
)
async def post_period_lock(
    request: Request,
    payload: PayrollPeriodLockCreate,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> PayrollPeriodLockResponse:
    assert ctx.organization_id is not None
    item = await lock_payroll_period(
        db,
        organization_id=ctx.organization_id,
        actor_user_id=ctx.user_id,
        payload=payload,
        ip_address=get_client_ip(request),
    )
    return PayrollPeriodLockResponse(**item)


@router.delete("/period-locks/{year}/{month}", response_model=MessageResponse)
async def remove_period_lock(
    year: int,
    month: int,
    request: Request,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    assert ctx.organization_id is not None
    await unlock_payroll_period(
        db,
        organization_id=ctx.organization_id,
        year=year,
        month=month,
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return MessageResponse(message=f"Competencia {month:02d}/{year} reaberta com sucesso.")

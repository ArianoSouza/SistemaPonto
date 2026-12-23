import uuid
from datetime import date

import jwt
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import TenantContext, require_roles, require_tenant_user
from app.core.security import decode_access_token
from app.db.session import AsyncSessionLocal, get_db
from app.models.enums import UserRole
from app.models.organization import Organization
from app.models.user import User
from app.core.timezone import now_local
from app.schemas.dashboard import (
    DashboardSummaryResponse,
    LiveEmployeeStatusType,
    MyPeriodSummaryResponse,
    RecalculateRequest,
    RecalculateResponse,
)
from app.schemas.hr import EmployeeMonthDetailResponse
from app.services.dashboard_service import (
    build_dashboard_summary,
    build_user_period_summary,
    recalculate_period,
)
from app.services.hr_service import build_employee_month_detail
from app.services.realtime_service import realtime_broadcaster

router = APIRouter(tags=["dashboard"])


async def _authenticate_sse_admin(
    request: Request,
    token: str | None = Query(default=None),
) -> TenantContext:
    """
    Autentica stream SSE aceitando Authorization Bearer header OU query param ?token=...
    Usa sessao de banco curta (fechada antes de iniciar o StreamingResponse) para nunca
    prender conexao nem locks no PostgreSQL durante o stream de longa duracao.
    """
    raw_token = token
    if not raw_token:
        auth_header = request.headers.get("authorization", "")
        if auth_header.lower().startswith("bearer "):
            raw_token = auth_header[7:].strip()

    if not raw_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Autenticacao obrigatoria.")

    try:
        payload = decode_access_token(raw_token)
        user_id = uuid.UUID(payload["sub"])
        role = UserRole(payload["role"])
        org_id = uuid.UUID(payload["org_id"]) if payload.get("org_id") else None
    except (jwt.PyJWTError, ValueError, KeyError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token invalido ou expirado.",
        ) from exc

    if role != UserRole.ADM or org_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Apenas administradores da organizacao podem assinar o stream em tempo real.",
        )

    async with AsyncSessionLocal() as db:
        user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
        if user is None or not user.is_active or user.organization_id != org_id or user.role != UserRole.ADM:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Sessao invalida.")

        org_active = (
            await db.execute(select(Organization.is_active).where(Organization.id == org_id))
        ).scalar_one_or_none()
        if not org_active:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Organizacao inativa.")

        return TenantContext(
            user_id=user.id,
            organization_id=user.organization_id,
            role=user.role,
            email=user.email,
            full_name=user.full_name,
        )


@router.get("/dashboard/summary", response_model=DashboardSummaryResponse)
async def get_dashboard_summary(
    ref_date: date | None = Query(default=None),
    status_filter: LiveEmployeeStatusType | None = Query(default=None, alias="status"),
    only_inconsistencies: bool = Query(default=False),
    search: str | None = Query(default=None),
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> DashboardSummaryResponse:
    assert ctx.organization_id is not None
    return await build_dashboard_summary(
        db,
        organization_id=ctx.organization_id,
        reference_date=ref_date,
        status_filter=status_filter,
        only_inconsistencies=only_inconsistencies,
        search=search,
    )


@router.get("/dashboard/stream")
async def stream_dashboard_events(
    ctx: TenantContext = Depends(_authenticate_sse_admin),
) -> StreamingResponse:
    assert ctx.organization_id is not None
    return StreamingResponse(
        realtime_broadcaster.subscribe(ctx.organization_id),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/dashboard/recalculate", response_model=RecalculateResponse)
async def trigger_period_recalculation(
    payload: RecalculateRequest,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> RecalculateResponse:
    assert ctx.organization_id is not None
    if payload.end_date < payload.start_date:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="end_date nao pode ser anterior a start_date.",
        )
    if (payload.end_date - payload.start_date).days > 93:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Periodo maximo para recalculo em lote e de 93 dias.",
        )
    count = await recalculate_period(
        db,
        organization_id=ctx.organization_id,
        start_date=payload.start_date,
        end_date=payload.end_date,
        user_id=payload.user_id,
    )
    return RecalculateResponse(
        recalculated_count=count,
        start_date=payload.start_date,
        end_date=payload.end_date,
    )


@router.get("/dashboard/employees/{user_id}/month", response_model=EmployeeMonthDetailResponse)
async def get_employee_month_detail(
    user_id: uuid.UUID,
    year: int | None = Query(default=None, ge=2000, le=2100),
    month: int | None = Query(default=None, ge=1, le=12),
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> EmployeeMonthDetailResponse:
    assert ctx.organization_id is not None
    today = now_local().date()
    return await build_employee_month_detail(
        db,
        organization_id=ctx.organization_id,
        user_id=user_id,
        year=year or today.year,
        month=month or today.month,
    )


@router.get("/reports/my-summary", response_model=MyPeriodSummaryResponse)
async def get_my_period_summary(
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    ctx: TenantContext = Depends(require_tenant_user),
    db: AsyncSession = Depends(get_db),
) -> MyPeriodSummaryResponse:
    assert ctx.organization_id is not None
    user = (await db.execute(select(User).where(User.id == ctx.user_id))).scalar_one()
    return await build_user_period_summary(
        db,
        organization_id=ctx.organization_id,
        user=user,
        start_date=start_date,
        end_date=end_date,
    )

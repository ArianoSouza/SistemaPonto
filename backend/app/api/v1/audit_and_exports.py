import calendar
import uuid
from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import (
    TenantContext,
    require_master,
    require_org_admin,
    require_tenant_user,
)
from app.core.timezone import now_local, now_utc, to_local_tz
from app.db.session import get_db
from app.models.audit import AuditLog
from app.models.enums import UserRole
from app.models.organization import Organization
from app.models.punch import TimeEntry, TimeEntryAdjustment
from app.models.user import User
from app.schemas.adjustment import AuditLogResponse, MasterMetricsResponse
from app.services.export_service import (
    build_export_filename,
    generate_timesheet_csv,
    generate_timesheet_pdf,
)

router = APIRouter(tags=["audit-and-exports"])

SECURITY_ALERT_ACTIONS = (
    "AUTH_REFRESH_REUSE_DETECTED",
    "PIN_LOCKOUT_TRIGGERED",
    "PUNCH_GEOFENCE_BLOCKED",
    "PUNCH_GEOFENCE_ALERT",
    "PUNCH_CLOCK_SKEW_DETECTED",
)


def _resolve_export_range(start_date: date | None, end_date: date | None) -> tuple[date, date]:
    today = now_local().date()
    if start_date is None and end_date is None:
        last_day = calendar.monthrange(today.year, today.month)[1]
        return date(today.year, today.month, 1), date(today.year, today.month, last_day)
    s = start_date or date(today.year, today.month, 1)
    e = end_date or today
    if e < s:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="end_date nao pode ser anterior a start_date.",
        )
    if (e - s).days > 186:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Periodo maximo para exportacao e de 186 dias.",
        )
    return s, e


@router.get("/audit-logs", response_model=list[AuditLogResponse])
async def list_audit_logs(
    organization_id: uuid.UUID | None = Query(default=None),
    action: str | None = Query(default=None),
    entity_type: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    ctx: TenantContext = Depends(require_org_admin),
    db: AsyncSession = Depends(get_db),
) -> list[AuditLogResponse]:
    stmt = select(AuditLog)
    if ctx.role == UserRole.ADM:
        # ADM sempre restrito estritamente a propria organizacao
        stmt = stmt.where(AuditLog.organization_id == ctx.organization_id)
    elif organization_id is not None:
        stmt = stmt.where(AuditLog.organization_id == organization_id)

    if action and action.strip():
        stmt = stmt.where(AuditLog.action.ilike(f"%{action.strip()}%"))
    if entity_type and entity_type.strip():
        stmt = stmt.where(AuditLog.entity_type == entity_type.strip())

    stmt = stmt.order_by(AuditLog.created_at.desc()).limit(limit)
    rows = (await db.execute(stmt)).scalars().all()
    return [
        AuditLogResponse(
            id=r.id,
            organization_id=r.organization_id,
            actor_user_id=r.actor_user_id,
            action=r.action,
            entity_type=r.entity_type,
            entity_id=r.entity_id,
            old_values=r.old_values,
            new_values=r.new_values,
            ip_address=str(r.ip_address) if r.ip_address is not None else None,
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.get("/exports/timesheet.csv")
async def export_timesheet_csv(
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    user_id: uuid.UUID | None = Query(default=None),
    ctx: TenantContext = Depends(require_tenant_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    assert ctx.organization_id is not None
    s_date, e_date = _resolve_export_range(start_date, end_date)
    effective_user_id = ctx.user_id if ctx.role == UserRole.FUNCIONARIO else user_id

    csv_bytes = await generate_timesheet_csv(
        db,
        organization_id=ctx.organization_id,
        start_date=s_date,
        end_date=e_date,
        user_id=effective_user_id,
    )
    filename = await build_export_filename(
        db,
        organization_id=ctx.organization_id,
        start_date=s_date,
        end_date=e_date,
        ext="csv",
        user_id=effective_user_id,
    )
    return Response(
        content=csv_bytes,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Access-Control-Expose-Headers": "Content-Disposition",
        },
    )


@router.get("/exports/timesheet.pdf")
async def export_timesheet_pdf(
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    user_id: uuid.UUID | None = Query(default=None),
    ctx: TenantContext = Depends(require_tenant_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    assert ctx.organization_id is not None
    s_date, e_date = _resolve_export_range(start_date, end_date)
    effective_user_id = ctx.user_id if ctx.role == UserRole.FUNCIONARIO else user_id

    pdf_bytes = await generate_timesheet_pdf(
        db,
        organization_id=ctx.organization_id,
        start_date=s_date,
        end_date=e_date,
        user_id=effective_user_id,
    )
    filename = await build_export_filename(
        db,
        organization_id=ctx.organization_id,
        start_date=s_date,
        end_date=e_date,
        ext="pdf",
        user_id=effective_user_id,
    )
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Access-Control-Expose-Headers": "Content-Disposition",
        },
    )


@router.get("/admin/metrics", response_model=MasterMetricsResponse)
async def get_master_metrics(
    ctx: TenantContext = Depends(require_master),
    db: AsyncSession = Depends(get_db),
) -> MasterMetricsResponse:
    await db.execute(text("SELECT 1"))
    utc_now = now_utc()
    since_24h = utc_now - timedelta(hours=24)

    total_orgs = (await db.execute(select(func.count(Organization.id)))).scalar_one()
    active_orgs = (
        await db.execute(select(func.count(Organization.id)).where(Organization.is_active.is_(True)))
    ).scalar_one()
    total_users = (await db.execute(select(func.count(User.id)))).scalar_one()
    total_entries = (await db.execute(select(func.count(TimeEntry.id)))).scalar_one()
    total_adjs = (await db.execute(select(func.count(TimeEntryAdjustment.id)))).scalar_one()
    recent_alerts = (
        await db.execute(
            select(func.count(AuditLog.id)).where(
                AuditLog.action.in_(SECURITY_ALERT_ACTIONS),
                AuditLog.created_at >= since_24h,
            )
        )
    ).scalar_one()

    return MasterMetricsResponse(
        database_status="ok",
        total_organizations=total_orgs,
        active_organizations=active_orgs,
        total_users=total_users,
        total_time_entries=total_entries,
        total_adjustments=total_adjs,
        recent_security_alerts=recent_alerts,
        server_time_utc=utc_now,
        server_time_local=to_local_tz(utc_now),
    )

import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import get_zoneinfo, to_local_tz
from app.models.enums import AdjustmentAction
from app.models.organization import Organization
from app.models.punch import TimeEntry, TimeEntryAdjustment
from app.models.user import User
from app.schemas.adjustment import TimeEntryAdjustmentCreate
from app.services.audit_service import record_audit_log
from app.services.calculation_service import recalculate_daily_summary
from app.services.hr_service import assert_date_not_locked
from app.services.realtime_service import realtime_broadcaster


async def create_time_entry_adjustment(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    payload: TimeEntryAdjustmentCreate,
    ip_address: str | None = None,
) -> tuple[TimeEntryAdjustment, Organization, User, User]:
    await assert_date_not_locked(
        db, organization_id=organization_id, target_date=payload.work_date
    )

    org = (
        await db.execute(select(Organization).where(Organization.id == organization_id))
    ).scalar_one()

    target_user = (
        await db.execute(
            select(User).where(
                User.id == payload.user_id,
                User.organization_id == organization_id,
            )
        )
    ).scalar_one_or_none()
    if target_user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Colaborador nao encontrado nesta organizacao.",
        )

    original_entry: TimeEntry | None = None
    if payload.original_entry_id is not None:
        original_entry = (
            await db.execute(
                select(TimeEntry).where(
                    TimeEntry.id == payload.original_entry_id,
                    TimeEntry.organization_id == organization_id,
                    TimeEntry.user_id == target_user.id,
                )
            )
        ).scalar_one_or_none()
        if original_entry is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Registro original de ponto nao encontrado para este colaborador nesta organizacao.",
            )

    adjusted_utc: datetime | None = None
    if payload.action in (AdjustmentAction.ADD_MISSING, AdjustmentAction.OVERRIDE_TIME):
        if payload.adjusted_timestamp_utc is not None:
            ts = payload.adjusted_timestamp_utc
            adjusted_utc = ts.astimezone(timezone.utc) if ts.tzinfo else ts.replace(tzinfo=timezone.utc)
        elif payload.adjusted_time_local is not None:
            local_date = payload.work_date + (timedelta(days=1) if payload.is_next_day_local else timedelta(0))
            local_dt = datetime.combine(
                local_date,
                payload.adjusted_time_local,
                tzinfo=get_zoneinfo(org.timezone),
            )
            adjusted_utc = local_dt.astimezone(timezone.utc)

    adj = TimeEntryAdjustment(
        organization_id=organization_id,
        original_entry_id=original_entry.id if original_entry else None,
        user_id=target_user.id,
        work_date=payload.work_date,
        entry_type=payload.entry_type,
        adjusted_timestamp_utc=adjusted_utc,
        action=payload.action,
        reason=payload.reason.strip(),
        approved_by_user_id=actor_user_id,
    )
    db.add(adj)
    await db.flush()

    await record_audit_log(
        db,
        action="TIME_ENTRY_ADJUSTED",
        entity_type="time_entry_adjustment",
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        entity_id=adj.id,
        old_values=(
            {
                "original_entry_id": str(original_entry.id),
                "original_recorded_at_utc": original_entry.recorded_at_utc.isoformat(),
                "entry_type": original_entry.entry_type.value,
            }
            if original_entry
            else None
        ),
        new_values={
            "user_id": str(target_user.id),
            "work_date": payload.work_date.isoformat(),
            "entry_type": payload.entry_type.value,
            "action": payload.action.value,
            "adjusted_timestamp_utc": adjusted_utc.isoformat() if adjusted_utc else None,
            "reason": adj.reason,
        },
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(adj)

    # Recalcula imediatamente o resumo diario aplicando o ajuste sobre time_entries originais
    await recalculate_daily_summary(
        db,
        organization_id=organization_id,
        user_id=target_user.id,
        work_date=payload.work_date,
        org_timezone=org.timezone,
        commit=True,
    )

    await realtime_broadcaster.publish(
        organization_id,
        "adjustment_recorded",
        {
            "adjustment_id": str(adj.id),
            "user_id": str(target_user.id),
            "user_name": target_user.full_name,
            "work_date": payload.work_date.isoformat(),
            "entry_type": payload.entry_type.value,
            "action": payload.action.value,
        },
    )

    approver = (await db.execute(select(User).where(User.id == actor_user_id))).scalar_one()
    return adj, org, target_user, approver


async def list_adjustments(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user_id: uuid.UUID | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
) -> tuple[list[dict], str]:
    org_tz = (
        await db.execute(select(Organization.timezone).where(Organization.id == organization_id))
    ).scalar_one()

    stmt = select(TimeEntryAdjustment).where(
        TimeEntryAdjustment.organization_id == organization_id
    )
    if user_id is not None:
        stmt = stmt.where(TimeEntryAdjustment.user_id == user_id)
    if start_date is not None:
        stmt = stmt.where(TimeEntryAdjustment.work_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(TimeEntryAdjustment.work_date <= end_date)
    stmt = stmt.order_by(TimeEntryAdjustment.created_at.desc())

    adjs = list((await db.execute(stmt)).scalars().all())
    user_ids = {a.user_id for a in adjs} | {a.approved_by_user_id for a in adjs}
    users_map: dict[uuid.UUID, str] = {}
    if user_ids:
        u_rows = (await db.execute(select(User.id, User.full_name).where(User.id.in_(user_ids)))).all()
        users_map = {row[0]: row[1] for row in u_rows}

    items = [
        {
            "id": a.id,
            "organization_id": a.organization_id,
            "original_entry_id": a.original_entry_id,
            "user_id": a.user_id,
            "user_name": users_map.get(a.user_id),
            "work_date": a.work_date,
            "entry_type": a.entry_type,
            "adjusted_timestamp_utc": a.adjusted_timestamp_utc,
            "adjusted_time_local": (
                to_local_tz(a.adjusted_timestamp_utc, org_tz)
                if a.adjusted_timestamp_utc
                else None
            ),
            "action": a.action,
            "reason": a.reason,
            "approved_by_user_id": a.approved_by_user_id,
            "approved_by_name": users_map.get(a.approved_by_user_id),
            "created_at": a.created_at,
        }
        for a in adjs
    ]
    return items, org_tz

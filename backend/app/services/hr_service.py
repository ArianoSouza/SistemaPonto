import calendar
import uuid
from datetime import date, timedelta
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import and_, extract, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import DailySummaryStatus, PunchType, UserRole
from app.models.hr import Holiday, JustifiedAbsence, PayrollPeriodLock
from app.models.organization import Organization
from app.models.punch import DailySummary, TimeEntry, TimeEntryAdjustment
from app.models.user import User
from app.schemas.hr import (
    EmployeeMonthDayItem,
    EmployeeMonthDetailResponse,
    HolidayCreate,
    JustifiedAbsenceCreate,
    PayrollPeriodLockCreate,
)
from app.services.audit_service import record_audit_log
from app.services.calculation_service import (
    quantize_money,
    resolve_effective_punches,
)
from app.services.dashboard_service import recalculate_period
from app.services.realtime_service import realtime_broadcaster

# Feriados nacionais fixos do Brasil (Lei 662/1949 + Lei 14.759/2023)
BRAZIL_FIXED_HOLIDAYS: tuple[tuple[int, int, str], ...] = (
    (1, 1, "Confraternizacao Universal"),
    (4, 21, "Tiradentes"),
    (5, 1, "Dia do Trabalhador"),
    (9, 7, "Independencia do Brasil"),
    (10, 12, "Nossa Senhora Aparecida"),
    (11, 2, "Finados"),
    (11, 15, "Proclamacao da Republica"),
    (11, 20, "Dia Nacional de Zumbi e da Consciencia Negra"),
    (12, 25, "Natal"),
)


# =============================================================================
# 1. Travas de Competencia (Fechamento Mensal)
# =============================================================================


async def is_month_locked(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    year: int,
    month: int,
) -> bool:
    res = await db.execute(
        select(PayrollPeriodLock.id).where(
            PayrollPeriodLock.organization_id == organization_id,
            PayrollPeriodLock.year == year,
            PayrollPeriodLock.month == month,
        )
    )
    return res.scalar_one_or_none() is not None


async def assert_date_not_locked(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    target_date: date,
) -> None:
    if await is_month_locked(
        db,
        organization_id=organization_id,
        year=target_date.year,
        month=target_date.month,
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Competencia {target_date.month:02d}/{target_date.year} esta fechada (travada). "
                "Reabra a competencia em Fechamento Mensal para efetuar alteracoes."
            ),
        )


async def assert_range_not_locked(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    start_date: date,
    end_date: date,
) -> None:
    months_seen: set[tuple[int, int]] = set()
    cur = start_date
    while cur <= end_date:
        ym = (cur.year, cur.month)
        if ym not in months_seen:
            months_seen.add(ym)
            await assert_date_not_locked(db, organization_id=organization_id, target_date=cur)
        cur += timedelta(days=1)


async def list_period_locks(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
) -> list[dict]:
    rows = list(
        (
            await db.execute(
                select(PayrollPeriodLock)
                .where(PayrollPeriodLock.organization_id == organization_id)
                .order_by(PayrollPeriodLock.year.desc(), PayrollPeriodLock.month.desc())
            )
        )
        .scalars()
        .all()
    )
    user_ids = {r.locked_by_user_id for r in rows}
    names: dict[uuid.UUID, str] = {}
    if user_ids:
        u_rows = (await db.execute(select(User.id, User.full_name).where(User.id.in_(user_ids)))).all()
        names = {u[0]: u[1] for u in u_rows}
    return [
        {
            "id": r.id,
            "organization_id": r.organization_id,
            "year": r.year,
            "month": r.month,
            "locked_by_user_id": r.locked_by_user_id,
            "locked_by_name": names.get(r.locked_by_user_id),
            "notes": r.notes,
            "locked_at": r.locked_at,
        }
        for r in rows
    ]


async def lock_payroll_period(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    payload: PayrollPeriodLockCreate,
    ip_address: str | None = None,
) -> dict:
    # Consolida todos os resumos diarios do mes antes de travar a competencia
    last_day = calendar.monthrange(payload.year, payload.month)[1]
    await recalculate_period(
        db,
        organization_id=organization_id,
        start_date=date(payload.year, payload.month, 1),
        end_date=date(payload.year, payload.month, last_day),
    )

    lock = PayrollPeriodLock(
        organization_id=organization_id,
        year=payload.year,
        month=payload.month,
        locked_by_user_id=actor_user_id,
        notes=payload.notes.strip() if payload.notes else None,
    )
    db.add(lock)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Competencia {payload.month:02d}/{payload.year} ja esta fechada.",
        ) from exc

    await record_audit_log(
        db,
        action="PAYROLL_PERIOD_CLOSED",
        entity_type="payroll_period_lock",
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        entity_id=lock.id,
        new_values={"year": lock.year, "month": lock.month, "notes": lock.notes},
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(lock)

    actor = (await db.execute(select(User.full_name).where(User.id == actor_user_id))).scalar_one()
    return {
        "id": lock.id,
        "organization_id": lock.organization_id,
        "year": lock.year,
        "month": lock.month,
        "locked_by_user_id": lock.locked_by_user_id,
        "locked_by_name": actor,
        "notes": lock.notes,
        "locked_at": lock.locked_at,
    }


async def unlock_payroll_period(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    year: int,
    month: int,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> None:
    lock = (
        await db.execute(
            select(PayrollPeriodLock).where(
                PayrollPeriodLock.organization_id == organization_id,
                PayrollPeriodLock.year == year,
                PayrollPeriodLock.month == month,
            )
        )
    ).scalar_one_or_none()
    if lock is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Competencia {month:02d}/{year} nao esta fechada.",
        )
    lock_id = lock.id
    await db.delete(lock)
    await record_audit_log(
        db,
        action="PAYROLL_PERIOD_REOPENED",
        entity_type="payroll_period_lock",
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        entity_id=lock_id,
        old_values={"year": year, "month": month},
        ip_address=ip_address,
    )
    await db.commit()


# =============================================================================
# 2. Feriados (Nacionais / Municipais / Recorrentes)
# =============================================================================


async def list_holidays(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    year: int | None = None,
) -> list[Holiday]:
    stmt = select(Holiday).where(Holiday.organization_id == organization_id)
    if year is not None:
        stmt = stmt.where(
            or_(
                extract("year", Holiday.holiday_date) == year,
                Holiday.is_recurring_yearly.is_(True),
            )
        )
    stmt = stmt.order_by(Holiday.holiday_date.asc())
    return list((await db.execute(stmt)).scalars().all())


async def create_holiday(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    payload: HolidayCreate,
    ip_address: str | None = None,
) -> Holiday:
    await assert_date_not_locked(
        db, organization_id=organization_id, target_date=payload.holiday_date
    )

    holiday = Holiday(
        organization_id=organization_id,
        holiday_date=payload.holiday_date,
        name=payload.name.strip(),
        is_recurring_yearly=payload.is_recurring_yearly,
    )
    db.add(holiday)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ja existe um feriado cadastrado nesta data para a organizacao.",
        ) from exc

    await record_audit_log(
        db,
        action="HOLIDAY_CREATED",
        entity_type="holiday",
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        entity_id=holiday.id,
        new_values={
            "holiday_date": holiday.holiday_date.isoformat(),
            "name": holiday.name,
            "is_recurring_yearly": holiday.is_recurring_yearly,
        },
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(holiday)

    await recalculate_period(
        db,
        organization_id=organization_id,
        start_date=holiday.holiday_date,
        end_date=holiday.holiday_date,
    )
    return holiday


async def seed_brazil_holidays_for_year(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    year: int,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> int:
    existing_dates = set(
        (
            await db.execute(
                select(Holiday.holiday_date).where(Holiday.organization_id == organization_id)
            )
        )
        .scalars()
        .all()
    )
    created = 0
    for m, d, name in BRAZIL_FIXED_HOLIDAYS:
        h_date = date(year, m, d)
        if h_date in existing_dates:
            continue
        if await is_month_locked(db, organization_id=organization_id, year=year, month=m):
            continue
        db.add(
            Holiday(
                organization_id=organization_id,
                holiday_date=h_date,
                name=name,
                is_recurring_yearly=True,
            )
        )
        created += 1

    if created > 0:
        await record_audit_log(
            db,
            action="HOLIDAYS_SEEDED_BRAZIL",
            entity_type="holiday",
            organization_id=organization_id,
            actor_user_id=actor_user_id,
            new_values={"year": year, "created_count": created},
            ip_address=ip_address,
        )
        await db.commit()
    return created


async def delete_holiday(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    holiday_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> None:
    holiday = (
        await db.execute(
            select(Holiday).where(
                Holiday.id == holiday_id,
                Holiday.organization_id == organization_id,
            )
        )
    ).scalar_one_or_none()
    if holiday is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Feriado nao encontrado.")

    await assert_date_not_locked(
        db, organization_id=organization_id, target_date=holiday.holiday_date
    )
    target_date = holiday.holiday_date
    await db.delete(holiday)
    await record_audit_log(
        db,
        action="HOLIDAY_DELETED",
        entity_type="holiday",
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        entity_id=holiday_id,
        old_values={"holiday_date": target_date.isoformat(), "name": holiday.name},
        ip_address=ip_address,
    )
    await db.commit()

    await recalculate_period(
        db,
        organization_id=organization_id,
        start_date=target_date,
        end_date=target_date,
    )


# =============================================================================
# 3. Abonos de Falta, Atestados e Ferias (JUSTIFIED)
# =============================================================================


async def list_absences(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user_id: uuid.UUID | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
) -> list[dict]:
    stmt = select(JustifiedAbsence).where(JustifiedAbsence.organization_id == organization_id)
    if user_id is not None:
        stmt = stmt.where(JustifiedAbsence.user_id == user_id)
    if start_date is not None:
        stmt = stmt.where(JustifiedAbsence.end_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(JustifiedAbsence.start_date <= end_date)
    stmt = stmt.order_by(JustifiedAbsence.start_date.desc(), JustifiedAbsence.created_at.desc())

    rows = list((await db.execute(stmt)).scalars().all())
    uids = {r.user_id for r in rows} | {r.approved_by_user_id for r in rows}
    names: dict[uuid.UUID, str] = {}
    if uids:
        u_rows = (await db.execute(select(User.id, User.full_name).where(User.id.in_(uids)))).all()
        names = {u[0]: u[1] for u in u_rows}
    return [
        {
            "id": r.id,
            "organization_id": r.organization_id,
            "user_id": r.user_id,
            "user_name": names.get(r.user_id),
            "start_date": r.start_date,
            "end_date": r.end_date,
            "absence_type": r.absence_type,
            "reason": r.reason,
            "approved_by_user_id": r.approved_by_user_id,
            "approved_by_name": names.get(r.approved_by_user_id),
            "created_at": r.created_at,
        }
        for r in rows
    ]


async def create_absence(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    payload: JustifiedAbsenceCreate,
    ip_address: str | None = None,
) -> dict:
    await assert_range_not_locked(
        db,
        organization_id=organization_id,
        start_date=payload.start_date,
        end_date=payload.end_date,
    )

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

    absence = JustifiedAbsence(
        organization_id=organization_id,
        user_id=target_user.id,
        start_date=payload.start_date,
        end_date=payload.end_date,
        absence_type=payload.absence_type,
        reason=payload.reason.strip(),
        approved_by_user_id=actor_user_id,
    )
    db.add(absence)
    await db.flush()

    await record_audit_log(
        db,
        action="JUSTIFIED_ABSENCE_CREATED",
        entity_type="justified_absence",
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        entity_id=absence.id,
        new_values={
            "user_id": str(target_user.id),
            "start_date": absence.start_date.isoformat(),
            "end_date": absence.end_date.isoformat(),
            "absence_type": absence.absence_type,
            "reason": absence.reason,
        },
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(absence)

    await recalculate_period(
        db,
        organization_id=organization_id,
        start_date=absence.start_date,
        end_date=absence.end_date,
        user_id=target_user.id,
    )
    await realtime_broadcaster.publish(
        organization_id,
        "adjustment_recorded",
        {
            "user_id": str(target_user.id),
            "user_name": target_user.full_name,
            "action": absence.absence_type,
            "start_date": absence.start_date.isoformat(),
            "end_date": absence.end_date.isoformat(),
        },
    )

    approver_name = (
        await db.execute(select(User.full_name).where(User.id == actor_user_id))
    ).scalar_one()
    return {
        "id": absence.id,
        "organization_id": absence.organization_id,
        "user_id": absence.user_id,
        "user_name": target_user.full_name,
        "start_date": absence.start_date,
        "end_date": absence.end_date,
        "absence_type": absence.absence_type,
        "reason": absence.reason,
        "approved_by_user_id": absence.approved_by_user_id,
        "approved_by_name": approver_name,
        "created_at": absence.created_at,
    }


async def delete_absence(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    absence_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> None:
    absence = (
        await db.execute(
            select(JustifiedAbsence).where(
                JustifiedAbsence.id == absence_id,
                JustifiedAbsence.organization_id == organization_id,
            )
        )
    ).scalar_one_or_none()
    if absence is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Abono nao encontrado.")

    await assert_range_not_locked(
        db,
        organization_id=organization_id,
        start_date=absence.start_date,
        end_date=absence.end_date,
    )
    s_date, e_date, uid = absence.start_date, absence.end_date, absence.user_id
    await db.delete(absence)
    await record_audit_log(
        db,
        action="JUSTIFIED_ABSENCE_DELETED",
        entity_type="justified_absence",
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        entity_id=absence_id,
        old_values={
            "user_id": str(uid),
            "start_date": s_date.isoformat(),
            "end_date": e_date.isoformat(),
            "absence_type": absence.absence_type,
        },
        ip_address=ip_address,
    )
    await db.commit()

    await recalculate_period(
        db,
        organization_id=organization_id,
        start_date=s_date,
        end_date=e_date,
        user_id=uid,
    )


# =============================================================================
# 4. Detalhamento Mensal por Colaborador (Drawer do Dashboard)
# =============================================================================


async def build_employee_month_detail(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
    year: int,
    month: int,
) -> EmployeeMonthDetailResponse:
    org = (
        await db.execute(select(Organization).where(Organization.id == organization_id))
    ).scalar_one()
    user = (
        await db.execute(
            select(User).where(
                User.id == user_id,
                User.organization_id == organization_id,
                User.role != UserRole.TOTEM,
            )
        )
    ).scalar_one_or_none()
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Colaborador nao encontrado nesta organizacao.",
        )

    last_day = calendar.monthrange(year, month)[1]
    month_start = date(year, month, 1)
    month_end = date(year, month, last_day)

    entries = list(
        (
            await db.execute(
                select(TimeEntry)
                .where(
                    TimeEntry.organization_id == organization_id,
                    TimeEntry.user_id == user_id,
                    TimeEntry.work_date >= month_start,
                    TimeEntry.work_date <= month_end,
                )
                .order_by(TimeEntry.recorded_at_utc.asc(), TimeEntry.nsr.asc())
            )
        )
        .scalars()
        .all()
    )
    adjs = list(
        (
            await db.execute(
                select(TimeEntryAdjustment)
                .where(
                    TimeEntryAdjustment.organization_id == organization_id,
                    TimeEntryAdjustment.user_id == user_id,
                    TimeEntryAdjustment.work_date >= month_start,
                    TimeEntryAdjustment.work_date <= month_end,
                )
                .order_by(TimeEntryAdjustment.created_at.asc())
            )
        )
        .scalars()
        .all()
    )
    summaries = {
        s.work_date: s
        for s in (
            await db.execute(
                select(DailySummary).where(
                    DailySummary.organization_id == organization_id,
                    DailySummary.user_id == user_id,
                    DailySummary.work_date >= month_start,
                    DailySummary.work_date <= month_end,
                )
            )
        )
        .scalars()
        .all()
    }
    holidays = list(
        (
            await db.execute(
                select(Holiday).where(
                    Holiday.organization_id == organization_id,
                    or_(
                        and_(
                            Holiday.holiday_date >= month_start,
                            Holiday.holiday_date <= month_end,
                        ),
                        and_(
                            Holiday.is_recurring_yearly.is_(True),
                            extract("month", Holiday.holiday_date) == month,
                        ),
                    ),
                )
            )
        )
        .scalars()
        .all()
    )
    holiday_by_day = {h.holiday_date.day: h.name for h in holidays}

    absences = list(
        (
            await db.execute(
                select(JustifiedAbsence).where(
                    JustifiedAbsence.organization_id == organization_id,
                    JustifiedAbsence.user_id == user_id,
                    JustifiedAbsence.start_date <= month_end,
                    JustifiedAbsence.end_date >= month_start,
                )
            )
        )
        .scalars()
        .all()
    )

    entries_by_date: dict[date, list[TimeEntry]] = {}
    for e in entries:
        entries_by_date.setdefault(e.work_date, []).append(e)

    adjs_by_date: dict[date, list[TimeEntryAdjustment]] = {}
    for a in adjs:
        adjs_by_date.setdefault(a.work_date, []).append(a)

    days_list: list[EmployeeMonthDayItem] = []
    cur = month_start
    while cur <= month_end:
        d_entries = entries_by_date.get(cur, [])
        d_adjs = adjs_by_date.get(cur, [])
        d_sum = summaries.get(cur)
        effective = resolve_effective_punches(d_entries, d_adjs, org.timezone)

        h_name = holiday_by_day.get(cur.day)
        d_abs = next((a for a in absences if a.start_date <= cur <= a.end_date), None)

        if d_sum is None and not d_entries and not d_adjs and h_name is None and d_abs is None:
            cur += timedelta(days=1)
            continue

        days_list.append(
            EmployeeMonthDayItem(
                work_date=cur,
                entrada_local=effective.get(PunchType.ENTRADA),
                saida_intervalo_local=effective.get(PunchType.SAIDA_INTERVALO),
                retorno_intervalo_local=effective.get(PunchType.RETORNO_INTERVALO),
                saida_local=effective.get(PunchType.SAIDA),
                worked_minutes=d_sum.worked_minutes if d_sum else 0,
                expected_minutes=d_sum.expected_minutes if d_sum else 0,
                balance_minutes=d_sum.balance_minutes if d_sum else 0,
                overtime_50_minutes=d_sum.overtime_50_minutes if d_sum else 0,
                overtime_100_minutes=d_sum.overtime_100_minutes if d_sum else 0,
                late_minutes=d_sum.late_minutes if d_sum else 0,
                night_minutes=d_sum.night_minutes if d_sum else 0,
                estimated_night_premium_amount=(
                    Decimal(d_sum.estimated_night_premium_amount) if d_sum else Decimal("0.00")
                ),
                estimated_pay_amount=Decimal(d_sum.estimated_pay_amount) if d_sum else Decimal("0.00"),
                estimated_deduction_amount=(
                    Decimal(d_sum.estimated_deduction_amount) if d_sum else Decimal("0.00")
                ),
                status=d_sum.status if d_sum else DailySummaryStatus.INCOMPLETE,
                is_holiday=h_name is not None,
                holiday_name=h_name,
                absence_type=d_abs.absence_type if d_abs else None,
                absence_reason=d_abs.reason if d_abs else None,
                has_adjustments=bool(d_adjs),
                has_geofence_alert=any(e.is_within_geofence is False for e in d_entries),
            )
        )
        cur += timedelta(days=1)

    locked = await is_month_locked(db, organization_id=organization_id, year=year, month=month)

    return EmployeeMonthDetailResponse(
        user_id=user.id,
        full_name=user.full_name,
        email=user.email,
        employee_code=user.employee_code,
        year=year,
        month=month,
        is_period_locked=locked,
        total_worked_minutes=sum(d.worked_minutes for d in days_list),
        total_expected_minutes=sum(d.expected_minutes for d in days_list),
        accumulated_balance_minutes=sum(d.balance_minutes for d in days_list),
        total_overtime_50_minutes=sum(d.overtime_50_minutes for d in days_list),
        total_overtime_100_minutes=sum(d.overtime_100_minutes for d in days_list),
        total_late_minutes=sum(d.late_minutes for d in days_list),
        total_night_minutes=sum(d.night_minutes for d in days_list),
        total_estimated_night_premium_amount=quantize_money(
            sum((d.estimated_night_premium_amount for d in days_list), Decimal("0.00"))
        ),
        total_estimated_pay_amount=quantize_money(
            sum((d.estimated_pay_amount for d in days_list), Decimal("0.00"))
        ),
        total_estimated_deduction_amount=quantize_money(
            sum((d.estimated_deduction_amount for d in days_list), Decimal("0.00"))
        ),
        days=list(reversed(days_list)),
    )

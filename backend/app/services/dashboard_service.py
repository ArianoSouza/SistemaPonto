import calendar
import uuid
from datetime import date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import now_local, now_utc, to_local_tz
from app.models.enums import DailySummaryStatus, PunchType, UserRole
from app.models.organization import Organization
from app.models.punch import DailySummary, TimeEntry, TimeEntryAdjustment
from app.models.user import User
from app.schemas.dashboard import (
    DailySummaryResponse,
    DashboardKpis,
    DashboardSummaryResponse,
    LiveEmployeeRow,
    LiveEmployeeStatusType,
    MyPeriodSummaryResponse,
)
from app.services.calculation_service import (
    _python_weekday_to_schema_dow,
    quantize_money,
    recalculate_daily_summary,
    resolve_effective_punches,
)
from app.services.schedule_service import get_active_schedules_for_org


def _month_bounds(ref: date) -> tuple[date, date]:
    last_day = calendar.monthrange(ref.year, ref.month)[1]
    return date(ref.year, ref.month, 1), date(ref.year, ref.month, last_day)


async def build_dashboard_summary(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    reference_date: date | None = None,
    status_filter: LiveEmployeeStatusType | None = None,
    only_inconsistencies: bool = False,
    search: str | None = None,
) -> DashboardSummaryResponse:
    org = (
        await db.execute(select(Organization).where(Organization.id == organization_id))
    ).scalar_one()

    utc_now = now_utc()
    local_now = to_local_tz(utc_now, org.timezone)
    ref_date = reference_date or local_now.date()
    month_start, month_end = _month_bounds(ref_date)

    # Colaboradores ativos da organizacao (FUNCIONARIO e ADM tambem podem bater ponto)
    users_stmt = (
        select(User)
        .where(
            User.organization_id == organization_id,
            User.is_active.is_(True),
            User.role.in_([UserRole.FUNCIONARIO, UserRole.ADM]),
        )
        .order_by(User.full_name.asc())
    )
    users = list((await db.execute(users_stmt)).scalars().all())

    # Batidas do dia de referencia
    day_entries_res = await db.execute(
        select(TimeEntry)
        .where(
            TimeEntry.organization_id == organization_id,
            TimeEntry.work_date == ref_date,
        )
        .order_by(TimeEntry.recorded_at_utc.asc(), TimeEntry.nsr.asc())
    )
    entries_by_user: dict[uuid.UUID, list[TimeEntry]] = {}
    for e in day_entries_res.scalars().all():
        entries_by_user.setdefault(e.user_id, []).append(e)

    day_adj_res = await db.execute(
        select(TimeEntryAdjustment).where(
            TimeEntryAdjustment.organization_id == organization_id,
            TimeEntryAdjustment.work_date == ref_date,
        )
    )
    adj_by_user: dict[uuid.UUID, list[TimeEntryAdjustment]] = {}
    for a in day_adj_res.scalars().all():
        adj_by_user.setdefault(a.user_id, []).append(a)

    # Resumos diarios do mes inteiro (para KPIs financeiros + saldo banco de horas + inconsistencias)
    month_summaries_res = await db.execute(
        select(DailySummary).where(
            DailySummary.organization_id == organization_id,
            DailySummary.work_date >= month_start,
            DailySummary.work_date <= month_end,
        )
    )
    summaries_by_user: dict[uuid.UUID, list[DailySummary]] = {}
    for s in month_summaries_res.scalars().all():
        summaries_by_user.setdefault(s.user_id, []).append(s)

    # Carrega todas as jornadas vigentes da organizacao em lote (1 query ao inves de N+1)
    schedules_by_user = await get_active_schedules_for_org(
        db,
        organization_id=organization_id,
        on_date=ref_date,
        user_ids=[u.id for u in users],
        tz_name=org.timezone,
    )

    rows: list[LiveEmployeeRow] = []
    kpi_working = 0
    kpi_break = 0
    kpi_finished = 0
    kpi_late_absent = 0
    kpi_day_off = 0
    kpi_geo_alerts = 0
    kpi_inconsistencies = 0
    kpi_month_ot_min = 0
    kpi_month_late_min = 0
    kpi_month_pay = Decimal("0.00")
    kpi_month_deduction = Decimal("0.00")

    dow = _python_weekday_to_schema_dow(ref_date)

    # --- Agregacao por colaborador (KPIs globais sao somados antes dos filtros de tela) ---
    for user in users:
        user_day_entries = entries_by_user.get(user.id, [])
        user_day_adjs = adj_by_user.get(user.id, [])
        effective = resolve_effective_punches(user_day_entries, user_day_adjs, org.timezone)

        schedule = schedules_by_user.get(user.id)
        sched_day = (
            next((d for d in schedule.days if d.day_of_week == dow), None)
            if schedule is not None
            else None
        )

        # Determina status ao vivo
        live_status: LiveEmployeeStatusType
        if PunchType.SAIDA in effective:
            live_status = "ENCERRADO"
        elif PunchType.RETORNO_INTERVALO in effective:
            live_status = "EM_EXPEDIENTE"
        elif PunchType.SAIDA_INTERVALO in effective:
            live_status = "EM_INTERVALO"
        elif PunchType.ENTRADA in effective:
            live_status = "EM_EXPEDIENTE"
        else:
            if sched_day is not None and not sched_day.is_workday:
                live_status = "FOLGA"
            elif sched_day is not None and sched_day.expected_entry is not None:
                expected_entry_dt = datetime.combine(
                    ref_date, sched_day.expected_entry, tzinfo=local_now.tzinfo
                )
                tol = timedelta(minutes=schedule.tolerance_minutes_per_punch if schedule else 5)
                if ref_date < local_now.date():
                    live_status = "AUSENTE"
                elif ref_date == local_now.date() and local_now > expected_entry_dt + tol:
                    live_status = "ATRASADO"
                else:
                    live_status = "AUSENTE"
            else:
                live_status = "FOLGA" if sched_day is None else "AUSENTE"

        # Agrega metricas mensais do colaborador
        u_summaries = summaries_by_user.get(user.id, [])
        today_sum = next((s for s in u_summaries if s.work_date == ref_date), None)

        m_balance = sum(s.balance_minutes for s in u_summaries)
        m_ot = sum(s.overtime_50_minutes + s.overtime_100_minutes for s in u_summaries)
        m_late = sum(s.late_minutes for s in u_summaries)
        m_night = sum(s.night_minutes for s in u_summaries)
        m_pay = quantize_money(sum((Decimal(s.estimated_pay_amount) for s in u_summaries), Decimal("0.00")))
        m_ded = quantize_money(
            sum((Decimal(s.estimated_deduction_amount) for s in u_summaries), Decimal("0.00"))
        )

        last_entry = user_day_entries[-1] if user_day_entries else None
        has_geo_alert_today = any(e.is_within_geofence is False for e in user_day_entries)
        past_incomplete = [
            s
            for s in u_summaries
            if s.work_date < local_now.date() and s.status == DailySummaryStatus.INCOMPLETE
        ]

        reasons: list[str] = []
        if has_geo_alert_today:
            reasons.append("Batida fora do geofence")
        if past_incomplete:
            reasons.append(f"{len(past_incomplete)} dia(s) com marcacao incompleta no mes")
        has_inconsistency = bool(reasons)

        # KPIs globais da organizacao (antes dos filtros de visualizacao)
        if live_status == "EM_EXPEDIENTE":
            kpi_working += 1
        elif live_status == "EM_INTERVALO":
            kpi_break += 1
        elif live_status == "ENCERRADO":
            kpi_finished += 1
        elif live_status in ("ATRASADO", "AUSENTE"):
            kpi_late_absent += 1
        elif live_status == "FOLGA":
            kpi_day_off += 1

        if has_geo_alert_today:
            kpi_geo_alerts += 1
        if has_inconsistency:
            kpi_inconsistencies += 1

        kpi_month_ot_min += m_ot
        kpi_month_late_min += m_late
        kpi_month_pay += m_pay
        kpi_month_deduction += m_ded

        row = LiveEmployeeRow(
            user_id=user.id,
            full_name=user.full_name,
            email=user.email,
            employee_code=user.employee_code,
            live_status=live_status,
            entrada_local=effective.get(PunchType.ENTRADA),
            saida_intervalo_local=effective.get(PunchType.SAIDA_INTERVALO),
            retorno_intervalo_local=effective.get(PunchType.RETORNO_INTERVALO),
            saida_local=effective.get(PunchType.SAIDA),
            last_auth_method=last_entry.auth_method if last_entry else None,
            last_is_within_geofence=last_entry.is_within_geofence if last_entry else None,
            last_latitude=last_entry.latitude if last_entry else None,
            last_longitude=last_entry.longitude if last_entry else None,
            today_worked_minutes=today_sum.worked_minutes if today_sum else 0,
            today_expected_minutes=(
                today_sum.expected_minutes
                if today_sum
                else (sched_day.expected_work_minutes if sched_day and sched_day.is_workday else 0)
            ),
            today_balance_minutes=today_sum.balance_minutes if today_sum else 0,
            month_time_bank_balance_minutes=m_balance,
            month_overtime_minutes=m_ot,
            month_late_minutes=m_late,
            month_night_minutes=m_night,
            month_estimated_pay_amount=m_pay,
            month_estimated_deduction_amount=m_ded,
            has_inconsistency=has_inconsistency,
            inconsistency_reason="; ".join(reasons) if reasons else None,
        )
        rows.append(row)

    # Aplica filtros opcionais na lista retornada
    filtered_rows = rows
    if status_filter is not None:
        filtered_rows = [r for r in filtered_rows if r.live_status == status_filter]
    if only_inconsistencies:
        filtered_rows = [r for r in filtered_rows if r.has_inconsistency]
    if search and search.strip():
        q = search.strip().lower()
        filtered_rows = [
            r
            for r in filtered_rows
            if q in r.full_name.lower()
            or q in r.email.lower()
            or (r.employee_code and q in r.employee_code.lower())
        ]

    return DashboardSummaryResponse(
        organization_id=org.id,
        organization_name=org.name,
        reference_date=ref_date,
        month_start=month_start,
        month_end=month_end,
        server_time_utc=utc_now,
        server_time_local=local_now,
        timezone=org.timezone,
        kpis=DashboardKpis(
            total_active_employees=len(users),
            working_now=kpi_working,
            on_break=kpi_break,
            finished_today=kpi_finished,
            late_or_absent=kpi_late_absent,
            day_off=kpi_day_off,
            geofence_alerts_today=kpi_geo_alerts,
            inconsistency_alerts=kpi_inconsistencies,
            month_overtime_minutes=kpi_month_ot_min,
            month_estimated_pay_amount=quantize_money(kpi_month_pay),
            month_late_minutes=kpi_month_late_min,
            month_estimated_deduction_amount=quantize_money(kpi_month_deduction),
        ),
        employees=filtered_rows,
    )


async def build_user_period_summary(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user: User,
    start_date: date | None = None,
    end_date: date | None = None,
) -> MyPeriodSummaryResponse:
    org = (
        await db.execute(select(Organization).where(Organization.id == organization_id))
    ).scalar_one()
    today = now_local(org.timezone).date()
    default_start, default_end = _month_bounds(today)
    s_date = start_date or default_start
    e_date = end_date or default_end

    res = await db.execute(
        select(DailySummary)
        .where(
            DailySummary.organization_id == organization_id,
            DailySummary.user_id == user.id,
            DailySummary.work_date >= s_date,
            DailySummary.work_date <= e_date,
        )
        .order_by(DailySummary.work_date.desc())
    )
    summaries = list(res.scalars().all())

    return MyPeriodSummaryResponse(
        user_id=user.id,
        full_name=user.full_name,
        employee_code=user.employee_code,
        start_date=s_date,
        end_date=e_date,
        total_worked_minutes=sum(s.worked_minutes for s in summaries),
        total_expected_minutes=sum(s.expected_minutes for s in summaries),
        accumulated_balance_minutes=sum(s.balance_minutes for s in summaries),
        total_overtime_50_minutes=sum(s.overtime_50_minutes for s in summaries),
        total_overtime_100_minutes=sum(s.overtime_100_minutes for s in summaries),
        total_late_minutes=sum(s.late_minutes for s in summaries),
        total_night_minutes=sum(s.night_minutes for s in summaries),
        total_estimated_night_premium_amount=quantize_money(
            sum((Decimal(s.estimated_night_premium_amount) for s in summaries), Decimal("0.00"))
        ),
        total_estimated_pay_amount=quantize_money(
            sum((Decimal(s.estimated_pay_amount) for s in summaries), Decimal("0.00"))
        ),
        total_estimated_deduction_amount=quantize_money(
            sum((Decimal(s.estimated_deduction_amount) for s in summaries), Decimal("0.00"))
        ),
        days=[DailySummaryResponse.model_validate(s) for s in summaries],
    )


async def recalculate_period(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    start_date: date,
    end_date: date,
    user_id: uuid.UUID | None = None,
) -> int:
    org = (
        await db.execute(select(Organization).where(Organization.id == organization_id))
    ).scalar_one()

    stmt = select(User.id).where(
        User.organization_id == organization_id,
        User.is_active.is_(True),
    )
    if user_id is not None:
        stmt = stmt.where(User.id == user_id)
    user_ids = list((await db.execute(stmt)).scalars().all())

    count = 0
    current = start_date
    while current <= end_date:
        for uid in user_ids:
            await recalculate_daily_summary(
                db,
                organization_id=organization_id,
                user_id=uid,
                work_date=current,
                org_timezone=org.timezone,
                commit=False,
            )
            count += 1
        current += timedelta(days=1)

    await db.commit()
    return count

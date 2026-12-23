import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import and_, extract, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import now_local, now_utc, to_local_tz
from app.models.enums import (
    AdjustmentAction,
    DailySummaryStatus,
    PunchType,
    SalaryType,
)
from app.models.hr import Holiday, JustifiedAbsence
from app.models.punch import DailySummary, TimeEntry, TimeEntryAdjustment
from app.models.schedule import WorkSchedule, WorkScheduleDay
from app.services.schedule_service import get_active_schedule_for_date

CENT = Decimal("0.01")
SIXTY = Decimal("60")
# CLT Art. 73: hora noturna reduzida de 52m30s (52.5 min) e adicional noturno de 20%
NIGHT_REDUCED_HOUR_MINUTES = Decimal("52.5")
NIGHT_PREMIUM_RATE = Decimal("0.20")


@dataclass(frozen=True)
class DailyCalculationResult:
    worked_minutes: int
    expected_minutes: int
    balance_minutes: int
    overtime_50_minutes: int
    overtime_100_minutes: int
    late_minutes: int
    estimated_pay_amount: Decimal
    estimated_deduction_amount: Decimal
    status: DailySummaryStatus
    night_minutes: int = 0
    estimated_night_premium_amount: Decimal = Decimal("0.00")


def quantize_money(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def compute_hourly_rate(
    *,
    salary_type: SalaryType,
    base_salary_or_rate: Decimal,
    monthly_hours_divisor: int,
) -> Decimal:
    """Retorna o valor-hora exato em Decimal (sem arredondamento prematuro)."""
    if salary_type == SalaryType.HOURLY:
        return Decimal(base_salary_or_rate)
    if monthly_hours_divisor <= 0:
        return Decimal("0.00")
    return Decimal(base_salary_or_rate) / Decimal(monthly_hours_divisor)


def _minutes_between(start_dt: datetime, end_dt: datetime) -> int:
    diff_seconds = (end_dt - start_dt).total_seconds()
    if diff_seconds <= 0:
        return 0
    return int(round(diff_seconds / 60.0))


def _expected_punch_datetime_local(
    work_date: date,
    expected_t: time,
    base_entry_t: time | None,
    tz_info,
) -> datetime:
    """Constroi datetime local esperado para uma marcacao, tratando virada noturna."""
    target_date = work_date
    if base_entry_t is not None and expected_t < base_entry_t:
        target_date = work_date + timedelta(days=1)
    return datetime.combine(target_date, expected_t, tzinfo=tz_info)


def calculate_day_pure(
    *,
    work_date: date,
    today_local: date,
    punches_by_type_local: dict[PunchType, datetime],
    schedule: WorkSchedule | None,
    schedule_day: WorkScheduleDay | None,
    is_holiday: bool = False,
    has_justified_adjustment: bool = False,
) -> DailyCalculationResult:
    """
    Nucleo puro e deterministico do motor de calculo CLT/Financeiro.
    Trabalha estritamente com minutos inteiros para tempo e Decimal para valores monetarios.
    """
    # Sem jornada configurada: soma tempo liquido se houver pares, sem calculo financeiro
    if schedule is None or schedule_day is None:
        worked = _compute_worked_minutes(punches_by_type_local)
        night_min = _compute_night_minutes(punches_by_type_local)
        has_any = bool(punches_by_type_local)
        is_complete = PunchType.ENTRADA in punches_by_type_local and PunchType.SAIDA in punches_by_type_local
        status = (
            DailySummaryStatus.COMPLETE
            if is_complete
            else (DailySummaryStatus.INCOMPLETE if has_any else DailySummaryStatus.DAY_OFF)
        )
        return DailyCalculationResult(
            worked_minutes=worked,
            expected_minutes=0,
            balance_minutes=worked,
            overtime_50_minutes=0,
            overtime_100_minutes=0,
            late_minutes=0,
            estimated_pay_amount=Decimal("0.00"),
            estimated_deduction_amount=Decimal("0.00"),
            status=status,
            night_minutes=night_min,
            estimated_night_premium_amount=Decimal("0.00"),
        )

    is_workday = bool(schedule_day.is_workday) and not is_holiday
    expected_minutes = int(schedule_day.expected_work_minutes) if is_workday else 0
    expects_break = bool(
        (schedule_day.expected_break_start and schedule_day.expected_break_end)
        or (schedule_day.expected_break_minutes and schedule_day.expected_break_minutes > 0)
    )

    hourly_rate = compute_hourly_rate(
        salary_type=schedule.salary_type,
        base_salary_or_rate=Decimal(schedule.base_salary_or_rate),
        monthly_hours_divisor=schedule.monthly_hours_divisor,
    )
    mult_weekday = Decimal(schedule.overtime_multiplier_weekday)
    mult_holiday = Decimal(schedule.overtime_multiplier_holiday)

    worked_minutes = _compute_worked_minutes(punches_by_type_local)
    night_minutes = _compute_night_minutes(punches_by_type_local)
    night_premium = (
        quantize_money(
            (Decimal(night_minutes) / NIGHT_REDUCED_HOUR_MINUTES)
            * hourly_rate
            * NIGHT_PREMIUM_RATE
        )
        if night_minutes > 0
        else Decimal("0.00")
    )
    has_entrada = PunchType.ENTRADA in punches_by_type_local
    has_saida = PunchType.SAIDA in punches_by_type_local
    has_break_pair = (
        PunchType.SAIDA_INTERVALO in punches_by_type_local
        and PunchType.RETORNO_INTERVALO in punches_by_type_local
    )
    has_partial_break = (
        (PunchType.SAIDA_INTERVALO in punches_by_type_local)
        != (PunchType.RETORNO_INTERVALO in punches_by_type_local)
    )

    is_complete_day = has_entrada and has_saida and not has_partial_break and (
        not expects_break or has_break_pair or worked_minutes > 0
    )

    # Caso 1: Dia de folga / domingo / feriado
    if not is_workday:
        if not punches_by_type_local:
            return DailyCalculationResult(
                worked_minutes=0,
                expected_minutes=0,
                balance_minutes=0,
                overtime_50_minutes=0,
                overtime_100_minutes=0,
                late_minutes=0,
                estimated_pay_amount=Decimal("0.00"),
                estimated_deduction_amount=Decimal("0.00"),
                status=DailySummaryStatus.DAY_OFF,
            )

        status = DailySummaryStatus.COMPLETE if is_complete_day else DailySummaryStatus.INCOMPLETE
        if not is_complete_day:
            return DailyCalculationResult(
                worked_minutes=worked_minutes,
                expected_minutes=0,
                balance_minutes=worked_minutes,
                overtime_50_minutes=0,
                overtime_100_minutes=0,
                late_minutes=0,
                estimated_pay_amount=Decimal("0.00"),
                estimated_deduction_amount=Decimal("0.00"),
                status=status,
            )

        ot100 = worked_minutes
        ot_pay = (
            Decimal("0.00")
            if schedule.time_bank_enabled
            else quantize_money((Decimal(ot100) / SIXTY) * hourly_rate * mult_holiday)
        )
        return DailyCalculationResult(
            worked_minutes=worked_minutes,
            expected_minutes=0,
            balance_minutes=worked_minutes,
            overtime_50_minutes=0,
            overtime_100_minutes=ot100,
            late_minutes=0,
            estimated_pay_amount=quantize_money(ot_pay + night_premium),
            estimated_deduction_amount=Decimal("0.00"),
            status=status,
            night_minutes=night_minutes,
            estimated_night_premium_amount=night_premium,
        )

    # Caso 2: Dia util sem nenhuma batida
    if not punches_by_type_local:
        if has_justified_adjustment:
            return DailyCalculationResult(
                worked_minutes=0,
                expected_minutes=expected_minutes,
                balance_minutes=0,
                overtime_50_minutes=0,
                overtime_100_minutes=0,
                late_minutes=0,
                estimated_pay_amount=Decimal("0.00"),
                estimated_deduction_amount=Decimal("0.00"),
                status=DailySummaryStatus.JUSTIFIED,
            )
        if work_date < today_local:
            deduction = (
                Decimal("0.00")
                if schedule.time_bank_enabled
                else quantize_money((Decimal(expected_minutes) / SIXTY) * hourly_rate)
            )
            return DailyCalculationResult(
                worked_minutes=0,
                expected_minutes=expected_minutes,
                balance_minutes=-expected_minutes,
                overtime_50_minutes=0,
                overtime_100_minutes=0,
                late_minutes=expected_minutes,
                estimated_pay_amount=Decimal("0.00"),
                estimated_deduction_amount=deduction,
                status=DailySummaryStatus.ABSENT,
            )
        return DailyCalculationResult(
            worked_minutes=0,
            expected_minutes=expected_minutes,
            balance_minutes=0,
            overtime_50_minutes=0,
            overtime_100_minutes=0,
            late_minutes=0,
            estimated_pay_amount=Decimal("0.00"),
            estimated_deduction_amount=Decimal("0.00"),
            status=DailySummaryStatus.INCOMPLETE,
        )

    # Caso 3: Dia util com batidas incompletas (em andamento ou esqueceu marcacao)
    if not is_complete_day:
        return DailyCalculationResult(
            worked_minutes=worked_minutes,
            expected_minutes=expected_minutes,
            balance_minutes=0,
            overtime_50_minutes=0,
            overtime_100_minutes=0,
            late_minutes=0,
            estimated_pay_amount=night_premium,
            estimated_deduction_amount=Decimal("0.00"),
            status=DailySummaryStatus.INCOMPLETE,
            night_minutes=night_minutes,
            estimated_night_premium_amount=night_premium,
        )

    # Caso 4: Dia util completo -> aplica regra de tolerancia CLT Art. 58 §1º
    raw_balance = worked_minutes - expected_minutes
    tol_per_punch = int(schedule.tolerance_minutes_per_punch)
    tol_daily = int(schedule.tolerance_minutes_daily)

    within_tolerance = _is_within_clt_tolerance(
        work_date=work_date,
        punches_by_type_local=punches_by_type_local,
        schedule_day=schedule_day,
        raw_balance=raw_balance,
        tol_per_punch=tol_per_punch,
        tol_daily=tol_daily,
    )

    effective_balance = 0 if within_tolerance else raw_balance
    overtime_50 = effective_balance if effective_balance > 0 else 0
    late_minutes = abs(effective_balance) if effective_balance < 0 else 0

    if schedule.time_bank_enabled:
        ot_pay_amount = Decimal("0.00")
        deduction_amount = Decimal("0.00")
    else:
        ot_pay_amount = (
            quantize_money((Decimal(overtime_50) / SIXTY) * hourly_rate * mult_weekday)
            if overtime_50 > 0
            else Decimal("0.00")
        )
        deduction_amount = (
            quantize_money((Decimal(late_minutes) / SIXTY) * hourly_rate)
            if late_minutes > 0
            else Decimal("0.00")
        )

    # Adicional noturno e sempre pago em folha (mesmo quando Banco de Horas esta ativo)
    total_pay_amount = quantize_money(ot_pay_amount + night_premium)

    return DailyCalculationResult(
        worked_minutes=worked_minutes,
        expected_minutes=expected_minutes,
        balance_minutes=effective_balance,
        overtime_50_minutes=overtime_50,
        overtime_100_minutes=0,
        late_minutes=late_minutes,
        estimated_pay_amount=total_pay_amount,
        estimated_deduction_amount=deduction_amount,
        status=DailySummaryStatus.COMPLETE,
        night_minutes=night_minutes,
        estimated_night_premium_amount=night_premium,
    )


def _compute_worked_minutes(punches: dict[PunchType, datetime]) -> int:
    """
    Calcula o total de minutos trabalhados liquidos no dia:
    - Com intervalo completo: (SAIDA_INTERVALO - ENTRADA) + (SAIDA - RETORNO_INTERVALO)
    - Parcial antes do retorno: (SAIDA_INTERVALO - ENTRADA)
    - Jornada corrida sem intervalo: (SAIDA - ENTRADA)
    """
    entrada = punches.get(PunchType.ENTRADA)
    saida_int = punches.get(PunchType.SAIDA_INTERVALO)
    ret_int = punches.get(PunchType.RETORNO_INTERVALO)
    saida = punches.get(PunchType.SAIDA)

    if entrada and saida_int and ret_int and saida:
        return _minutes_between(entrada, saida_int) + _minutes_between(ret_int, saida)
    if entrada and saida_int and not ret_int and not saida:
        return _minutes_between(entrada, saida_int)
    if entrada and saida and not saida_int and not ret_int:
        return _minutes_between(entrada, saida)
    return 0


def _night_overlap_seconds(start_dt: datetime, end_dt: datetime) -> float:
    """
    Calcula a sobreposicao em segundos de um intervalo [start_dt, end_dt] com o periodo
    noturno CLT (22:00 as 05:00 no fuso local da organizacao).
    """
    if end_dt <= start_dt:
        return 0.0
    tz = start_dt.tzinfo
    total_sec = 0.0
    day_cursor = start_dt.date() - timedelta(days=1)
    last_day = end_dt.date()
    while day_cursor <= last_day:
        win_start = datetime.combine(day_cursor, time(22, 0), tzinfo=tz)
        win_end = datetime.combine(day_cursor + timedelta(days=1), time(5, 0), tzinfo=tz)
        ov_start = max(start_dt, win_start)
        ov_end = min(end_dt, win_end)
        if ov_end > ov_start:
            total_sec += (ov_end - ov_start).total_seconds()
        day_cursor += timedelta(days=1)
    return total_sec


def _compute_night_minutes(punches: dict[PunchType, datetime]) -> int:
    """Retorna minutos inteiros trabalhados dentro da janela noturna (22:00-05:00)."""
    entrada = punches.get(PunchType.ENTRADA)
    saida_int = punches.get(PunchType.SAIDA_INTERVALO)
    ret_int = punches.get(PunchType.RETORNO_INTERVALO)
    saida = punches.get(PunchType.SAIDA)

    intervals: list[tuple[datetime, datetime]] = []
    if entrada and saida_int and ret_int and saida:
        intervals = [(entrada, saida_int), (ret_int, saida)]
    elif entrada and saida_int and not ret_int and not saida:
        intervals = [(entrada, saida_int)]
    elif entrada and saida and not saida_int and not ret_int:
        intervals = [(entrada, saida)]

    total_seconds = sum(_night_overlap_seconds(s, e) for s, e in intervals)
    if total_seconds <= 0:
        return 0
    return int(round(total_seconds / 60.0))


def _is_within_clt_tolerance(
    *,
    work_date: date,
    punches_by_type_local: dict[PunchType, datetime],
    schedule_day: WorkScheduleDay,
    raw_balance: int,
    tol_per_punch: int,
    tol_daily: int,
) -> bool:
    """
    CLT Art. 58 §1º: Nao serao descontadas nem computadas como jornada extraordinaria
    as variacoes de horario no registro de ponto nao excedentes de 5 minutos por marcacao,
    observado o limite maximo de 10 minutos diarios.
    """
    if raw_balance == 0:
        return True
    if abs(raw_balance) > tol_daily:
        return False

    expected_map: dict[PunchType, time | None] = {
        PunchType.ENTRADA: schedule_day.expected_entry,
        PunchType.SAIDA_INTERVALO: schedule_day.expected_break_start,
        PunchType.RETORNO_INTERVALO: schedule_day.expected_break_end,
        PunchType.SAIDA: schedule_day.expected_exit,
    }

    total_abs_punch_deviation = 0
    checked_any_punch = False
    for punch_type, actual_dt in punches_by_type_local.items():
        exp_t = expected_map.get(punch_type)
        if exp_t is None:
            continue
        checked_any_punch = True
        exp_dt = _expected_punch_datetime_local(
            work_date=work_date,
            expected_t=exp_t,
            base_entry_t=schedule_day.expected_entry,
            tz_info=actual_dt.tzinfo,
        )
        dev_minutes = int(round(abs((actual_dt - exp_dt).total_seconds()) / 60.0))
        if dev_minutes > tol_per_punch:
            return False
        total_abs_punch_deviation += dev_minutes

    if checked_any_punch and total_abs_punch_deviation > tol_daily:
        return False

    # Intervalo flexivel (sem horario fixo, mas com duracao esperada, ex.: 15 min de estagiario):
    # nao penaliza o horario em que o intervalo foi tirado, apenas desvios na duracao real da pausa.
    has_flexible_break = (
        schedule_day.expected_break_start is None
        and schedule_day.expected_break_end is None
        and schedule_day.expected_break_minutes is not None
        and schedule_day.expected_break_minutes > 0
    )
    if has_flexible_break:
        saida_int = punches_by_type_local.get(PunchType.SAIDA_INTERVALO)
        ret_int = punches_by_type_local.get(PunchType.RETORNO_INTERVALO)
        if saida_int is not None and ret_int is not None:
            actual_break_min = _minutes_between(saida_int, ret_int)
            break_dev = abs(actual_break_min - int(schedule_day.expected_break_minutes))
            if break_dev > tol_per_punch:
                return False
            total_abs_punch_deviation += break_dev
            if total_abs_punch_deviation > tol_daily:
                return False

    return True


def resolve_effective_punches(
    raw_entries: list[TimeEntry],
    adjustments: list[TimeEntryAdjustment],
    org_timezone: str,
) -> dict[PunchType, datetime]:
    """
    Aplica ajustes auditados (ADD_MISSING, OVERRIDE_TIME, DISREGARD) sobre as batidas
    originais imutaveis para obter os horarios efetivos usados no calculo.
    """
    disregarded_ids = {
        adj.original_entry_id
        for adj in adjustments
        if adj.action == AdjustmentAction.DISREGARD and adj.original_entry_id is not None
    }
    overrides_by_original_id = {
        adj.original_entry_id: adj
        for adj in adjustments
        if adj.action == AdjustmentAction.OVERRIDE_TIME
        and adj.original_entry_id is not None
        and adj.adjusted_timestamp_utc is not None
    }

    effective: dict[PunchType, datetime] = {}
    for entry in sorted(raw_entries, key=lambda e: (e.recorded_at_utc, e.nsr)):
        if entry.id in disregarded_ids:
            continue
        override = overrides_by_original_id.get(entry.id)
        ts_utc = override.adjusted_timestamp_utc if override else entry.recorded_at_utc
        assert ts_utc is not None
        effective[entry.entry_type] = to_local_tz(ts_utc, org_timezone)

    for adj in sorted(adjustments, key=lambda a: a.created_at):
        if adj.action == AdjustmentAction.ADD_MISSING and adj.adjusted_timestamp_utc is not None:
            effective[adj.entry_type] = to_local_tz(adj.adjusted_timestamp_utc, org_timezone)
        elif (
            adj.action == AdjustmentAction.OVERRIDE_TIME
            and adj.original_entry_id is None
            and adj.adjusted_timestamp_utc is not None
        ):
            effective[adj.entry_type] = to_local_tz(adj.adjusted_timestamp_utc, org_timezone)

    return effective


def _python_weekday_to_schema_dow(d: date) -> int:
    """Converte Python weekday (0=Seg..6=Dom) para schema do banco (0=Dom..6=Sab)."""
    return (d.weekday() + 1) % 7


async def recalculate_daily_summary(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
    work_date: date,
    org_timezone: str = "America/Sao_Paulo",
    is_holiday: bool = False,
    commit: bool = True,
) -> DailySummary:
    """Recalcula e faz upsert do DailySummary de um usuario em uma data especifica."""
    entries_res = await db.execute(
        select(TimeEntry)
        .where(
            TimeEntry.organization_id == organization_id,
            TimeEntry.user_id == user_id,
            TimeEntry.work_date == work_date,
        )
        .order_by(TimeEntry.recorded_at_utc.asc(), TimeEntry.nsr.asc())
    )
    raw_entries = list(entries_res.scalars().all())

    adj_res = await db.execute(
        select(TimeEntryAdjustment)
        .where(
            TimeEntryAdjustment.organization_id == organization_id,
            TimeEntryAdjustment.user_id == user_id,
            TimeEntryAdjustment.work_date == work_date,
        )
        .order_by(TimeEntryAdjustment.created_at.asc())
    )
    adjustments = list(adj_res.scalars().all())

    effective_punches = resolve_effective_punches(raw_entries, adjustments, org_timezone)
    schedule = await get_active_schedule_for_date(
        db,
        organization_id=organization_id,
        user_id=user_id,
        on_date=work_date,
        tz_name=org_timezone,
    )

    schedule_day: WorkScheduleDay | None = None
    if schedule is not None:
        dow = _python_weekday_to_schema_dow(work_date)
        schedule_day = next((d for d in schedule.days if d.day_of_week == dow), None)

    # Verifica automaticamente se a data e feriado cadastrado na organizacao (fixo ou recorrente anual)
    effective_holiday = is_holiday
    if not effective_holiday:
        holiday_res = await db.execute(
            select(Holiday.id)
            .where(
                Holiday.organization_id == organization_id,
                or_(
                    Holiday.holiday_date == work_date,
                    and_(
                        Holiday.is_recurring_yearly.is_(True),
                        extract("month", Holiday.holiday_date) == work_date.month,
                        extract("day", Holiday.holiday_date) == work_date.day,
                    ),
                ),
            )
            .limit(1)
        )
        effective_holiday = holiday_res.scalar_one_or_none() is not None

    # Verifica se existe abono/atestado/ferias cobrindo esta data para o colaborador
    absence_res = await db.execute(
        select(JustifiedAbsence.id)
        .where(
            JustifiedAbsence.organization_id == organization_id,
            JustifiedAbsence.user_id == user_id,
            JustifiedAbsence.start_date <= work_date,
            JustifiedAbsence.end_date >= work_date,
        )
        .limit(1)
    )
    has_justified = absence_res.scalar_one_or_none() is not None

    calc = calculate_day_pure(
        work_date=work_date,
        today_local=now_local(org_timezone).date(),
        punches_by_type_local=effective_punches,
        schedule=schedule,
        schedule_day=schedule_day,
        is_holiday=effective_holiday,
        has_justified_adjustment=has_justified,
    )

    existing_res = await db.execute(
        select(DailySummary).where(
            and_(
                DailySummary.organization_id == organization_id,
                DailySummary.user_id == user_id,
                DailySummary.work_date == work_date,
            )
        )
    )
    summary = existing_res.scalar_one_or_none()
    if summary is None:
        summary = DailySummary(
            organization_id=organization_id,
            user_id=user_id,
            work_date=work_date,
        )
        db.add(summary)

    summary.worked_minutes = calc.worked_minutes
    summary.expected_minutes = calc.expected_minutes
    summary.balance_minutes = calc.balance_minutes
    summary.overtime_50_minutes = calc.overtime_50_minutes
    summary.overtime_100_minutes = calc.overtime_100_minutes
    summary.late_minutes = calc.late_minutes
    summary.night_minutes = calc.night_minutes
    summary.estimated_night_premium_amount = calc.estimated_night_premium_amount
    summary.estimated_pay_amount = calc.estimated_pay_amount
    summary.estimated_deduction_amount = calc.estimated_deduction_amount
    summary.status = calc.status
    summary.recalculated_at = now_utc()

    if commit:
        await db.commit()
        await db.refresh(summary)
    else:
        await db.flush()
    return summary

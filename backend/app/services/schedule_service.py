import uuid
from datetime import date, timedelta

from fastapi import HTTPException, status
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import now_local
from app.models.schedule import WorkSchedule, WorkScheduleDay
from app.models.user import User
from app.schemas.schedule import WorkScheduleCreate, WorkScheduleUpdate
from app.services.audit_service import record_audit_log


def _ranges_overlap(
    start_a: date,
    end_a: date | None,
    start_b: date,
    end_b: date | None,
) -> bool:
    """Verifica se dois intervalos [start, end] (end=None -> infinito) se sobrepoem."""
    if end_a is not None and end_a < start_b:
        return False
    if end_b is not None and end_b < start_a:
        return False
    return True


async def create_work_schedule(
    db: AsyncSession,
    *,
    user: User,
    payload: WorkScheduleCreate,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> WorkSchedule:
    if user.organization_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="ADM_MASTER nao possui jornada de trabalho.",
        )

    existing_res = await db.execute(
        select(WorkSchedule)
        .where(
            WorkSchedule.organization_id == user.organization_id,
            WorkSchedule.user_id == user.id,
        )
        .order_by(WorkSchedule.effective_from.asc())
    )
    existing_schedules = list(existing_res.scalars().all())

    # Auto-encerramento de jornada aberta anterior quando a nova inicia em data posterior
    for sched in existing_schedules:
        if sched.effective_to is None and sched.effective_from < payload.effective_from:
            sched.effective_to = payload.effective_from - timedelta(days=1)

    # Verifica sobreposicao com todas as jornadas (ja considerando eventual auto-encerramento)
    for sched in existing_schedules:
        if _ranges_overlap(
            sched.effective_from,
            sched.effective_to,
            payload.effective_from,
            payload.effective_to,
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"Periodo de vigencia ({payload.effective_from} .. {payload.effective_to or 'aberto'}) "
                    f"sobrepoe a jornada existente ({sched.effective_from} .. {sched.effective_to or 'aberto'})."
                ),
            )

    schedule = WorkSchedule(
        organization_id=user.organization_id,
        user_id=user.id,
        effective_from=payload.effective_from,
        effective_to=payload.effective_to,
        tolerance_minutes_per_punch=payload.tolerance_minutes_per_punch,
        tolerance_minutes_daily=payload.tolerance_minutes_daily,
        salary_type=payload.salary_type,
        base_salary_or_rate=payload.base_salary_or_rate,
        monthly_hours_divisor=payload.monthly_hours_divisor,
        overtime_multiplier_weekday=payload.overtime_multiplier_weekday,
        overtime_multiplier_holiday=payload.overtime_multiplier_holiday,
        time_bank_enabled=payload.time_bank_enabled,
        days=[
            WorkScheduleDay(
                day_of_week=d.day_of_week,
                is_workday=d.is_workday,
                expected_entry=d.expected_entry,
                expected_break_start=d.expected_break_start,
                expected_break_end=d.expected_break_end,
                expected_break_minutes=d.expected_break_minutes,
                expected_exit=d.expected_exit,
                expected_work_minutes=d.expected_work_minutes or 0,
            )
            for d in sorted(payload.days, key=lambda x: x.day_of_week)
        ],
    )
    db.add(schedule)
    await db.flush()

    await record_audit_log(
        db,
        action="WORK_SCHEDULE_CREATED",
        entity_type="work_schedule",
        organization_id=user.organization_id,
        actor_user_id=actor_user_id,
        entity_id=schedule.id,
        new_values={
            "user_id": str(user.id),
            "effective_from": schedule.effective_from.isoformat(),
            "effective_to": schedule.effective_to.isoformat() if schedule.effective_to else None,
            "salary_type": schedule.salary_type.value,
            "base_salary_or_rate": str(schedule.base_salary_or_rate),
            "time_bank_enabled": schedule.time_bank_enabled,
        },
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(schedule)
    return schedule


async def list_user_schedules(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
) -> list[WorkSchedule]:
    result = await db.execute(
        select(WorkSchedule)
        .where(
            WorkSchedule.organization_id == organization_id,
            WorkSchedule.user_id == user_id,
        )
        .order_by(WorkSchedule.effective_from.desc())
    )
    return list(result.scalars().all())


async def get_active_schedule_for_date(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
    on_date: date | None = None,
    tz_name: str | None = None,
) -> WorkSchedule | None:
    target_date = on_date or now_local(tz_name).date()
    result = await db.execute(
        select(WorkSchedule)
        .where(
            WorkSchedule.organization_id == organization_id,
            WorkSchedule.user_id == user_id,
            WorkSchedule.effective_from <= target_date,
            or_(
                WorkSchedule.effective_to.is_(None),
                WorkSchedule.effective_to >= target_date,
            ),
        )
        .order_by(WorkSchedule.effective_from.desc())
        .limit(1)
    )
    return result.scalar_one_or_none()


async def get_active_schedules_for_org(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    on_date: date | None = None,
    user_ids: list[uuid.UUID] | None = None,
    tz_name: str | None = None,
) -> dict[uuid.UUID, WorkSchedule]:
    """
    Carrega em uma unica query (evitando N+1) a jornada vigente de todos os colaboradores
    da organizacao na data de referencia, mapeada por user_id.
    """
    target_date = on_date or now_local(tz_name).date()
    stmt = (
        select(WorkSchedule)
        .where(
            WorkSchedule.organization_id == organization_id,
            WorkSchedule.effective_from <= target_date,
            or_(
                WorkSchedule.effective_to.is_(None),
                WorkSchedule.effective_to >= target_date,
            ),
        )
        .order_by(WorkSchedule.user_id.asc(), WorkSchedule.effective_from.desc())
    )
    if user_ids is not None:
        if not user_ids:
            return {}
        stmt = stmt.where(WorkSchedule.user_id.in_(user_ids))

    rows = (await db.execute(stmt)).scalars().all()
    schedules_by_user: dict[uuid.UUID, WorkSchedule] = {}
    for sched in rows:
        # Como esta ordenado por effective_from DESC, a primeira ocorrencia por user_id e a mais recente
        if sched.user_id not in schedules_by_user:
            schedules_by_user[sched.user_id] = sched
    return schedules_by_user


async def update_work_schedule(
    db: AsyncSession,
    *,
    schedule_id: uuid.UUID,
    organization_id: uuid.UUID | None,
    payload: WorkScheduleUpdate,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> WorkSchedule:
    stmt = select(WorkSchedule).where(WorkSchedule.id == schedule_id)
    if organization_id is not None:
        stmt = stmt.where(WorkSchedule.organization_id == organization_id)
    result = await db.execute(stmt)
    schedule = result.scalar_one_or_none()
    if schedule is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Jornada nao encontrada.")

    updates = payload.model_dump(exclude_unset=True)
    new_effective_to = updates.get("effective_to", schedule.effective_to)
    if new_effective_to is not None and new_effective_to < schedule.effective_from:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="effective_to nao pode ser anterior a effective_from.",
        )

    # Checa sobreposicao com outras jornadas do mesmo colaborador caso effective_to mude
    if "effective_to" in updates:
        others_res = await db.execute(
            select(WorkSchedule).where(
                and_(
                    WorkSchedule.organization_id == schedule.organization_id,
                    WorkSchedule.user_id == schedule.user_id,
                    WorkSchedule.id != schedule.id,
                )
            )
        )
        for other in others_res.scalars().all():
            if _ranges_overlap(
                schedule.effective_from,
                new_effective_to,
                other.effective_from,
                other.effective_to,
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Novo effective_to gera sobreposicao com outra jornada do colaborador.",
                )

    old_values = {
        "effective_to": schedule.effective_to.isoformat() if schedule.effective_to else None,
        "salary_type": schedule.salary_type.value,
        "base_salary_or_rate": str(schedule.base_salary_or_rate),
        "time_bank_enabled": schedule.time_bank_enabled,
    }

    for field in (
        "effective_to",
        "tolerance_minutes_per_punch",
        "tolerance_minutes_daily",
        "salary_type",
        "base_salary_or_rate",
        "monthly_hours_divisor",
        "overtime_multiplier_weekday",
        "overtime_multiplier_holiday",
        "time_bank_enabled",
    ):
        if field in updates:
            setattr(schedule, field, updates[field])

    if payload.days is not None:
        schedule.days.clear()
        await db.flush()
        for d in sorted(payload.days, key=lambda x: x.day_of_week):
            schedule.days.append(
                WorkScheduleDay(
                    day_of_week=d.day_of_week,
                    is_workday=d.is_workday,
                    expected_entry=d.expected_entry,
                    expected_break_start=d.expected_break_start,
                    expected_break_end=d.expected_break_end,
                    expected_break_minutes=d.expected_break_minutes,
                    expected_exit=d.expected_exit,
                    expected_work_minutes=d.expected_work_minutes or 0,
                )
            )

    await record_audit_log(
        db,
        action="WORK_SCHEDULE_UPDATED",
        entity_type="work_schedule",
        organization_id=schedule.organization_id,
        actor_user_id=actor_user_id,
        entity_id=schedule.id,
        old_values=old_values,
        new_values={
            "effective_to": schedule.effective_to.isoformat() if schedule.effective_to else None,
            "salary_type": schedule.salary_type.value,
            "base_salary_or_rate": str(schedule.base_salary_or_rate),
            "time_bank_enabled": schedule.time_bank_enabled,
        },
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(schedule)
    return schedule

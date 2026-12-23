"""
Script de simulacao realista: 1 empresa + 1 ADM + 1 TOTEM + 10 funcionarios
ao longo de 30 dias com perfis variados de pontualidade, horas extras, faltas,
banco de horas, turno noturno, alertas de geofence e ajustes auditados.

Execucao no container backend:
    python -m app.seed_demo
"""
import asyncio
import random
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal

from sqlalchemy import select

from app.core.timezone import get_zoneinfo, now_local
from app.db.session import AsyncSessionLocal
from app.models.enums import (
    AdjustmentAction,
    AuthMethod,
    PunchType,
    SalaryType,
    UserRole,
)
from app.models.organization import Organization
from app.models.punch import TimeEntry
from app.schemas.adjustment import TimeEntryAdjustmentCreate
from app.schemas.schedule import WorkScheduleCreate, WorkScheduleDayInput
from app.schemas.user import UserCreate
from app.services.adjustment_service import create_time_entry_adjustment
from app.services.dashboard_service import recalculate_period
from app.services.punch_service import register_time_entry, verify_organization_chain
from app.services.schedule_service import create_work_schedule
from app.services.seed_service import seed_master_admin
from app.services.user_service import create_org_user

DEMO_ORG_CNPJ = "45.678.901/0001-23"
DEMO_ORG_NAME = "TechNova Solucoes Industriais LTDA"
BASE_LAT = Decimal("-23.5614140")
BASE_LNG = Decimal("-46.6558819")


@dataclass
class EmployeeSpec:
    full_name: str
    email: str
    code: str
    pin: str
    profile: str
    salary_type: SalaryType
    base_salary: Decimal
    time_bank: bool
    workdays: tuple[int, ...]  # 0=Dom .. 6=Sab
    entry_t: time
    break_start_t: time | None
    break_end_t: time | None
    exit_t: time
    sat_short: bool = False
    is_night_shift: bool = False


EMPLOYEES: list[EmployeeSpec] = [
    EmployeeSpec(
        full_name="Ana Carolina Mendes",
        email="ana.mendes@technova.com.br",
        code="TN001",
        pin="100001",
        profile="pontual",
        salary_type=SalaryType.MONTHLY,
        base_salary=Decimal("4400.00"),
        time_bank=False,
        workdays=(1, 2, 3, 4, 5),
        entry_t=time(8, 0),
        break_start_t=time(12, 0),
        break_end_t=time(13, 0),
        exit_t=time(17, 0),
    ),
    EmployeeSpec(
        full_name="Bruno Henrique Silva",
        email="bruno.silva@technova.com.br",
        code="TN002",
        pin="100002",
        profile="atrasos_frequentes",
        salary_type=SalaryType.MONTHLY,
        base_salary=Decimal("2860.00"),
        time_bank=False,
        workdays=(1, 2, 3, 4, 5),
        entry_t=time(8, 0),
        break_start_t=time(12, 0),
        break_end_t=time(13, 0),
        exit_t=time(17, 0),
    ),
    EmployeeSpec(
        full_name="Camila Ferreira Costa",
        email="camila.costa@technova.com.br",
        code="TN003",
        pin="100003",
        profile="horas_extras",
        salary_type=SalaryType.MONTHLY,
        base_salary=Decimal("5500.00"),
        time_bank=False,
        workdays=(1, 2, 3, 4, 5),
        entry_t=time(8, 0),
        break_start_t=time(12, 0),
        break_end_t=time(13, 0),
        exit_t=time(17, 0),
    ),
    EmployeeSpec(
        full_name="Diego Oliveira Santos",
        email="diego.santos@technova.com.br",
        code="TN004",
        pin="100004",
        profile="banco_positivo",
        salary_type=SalaryType.MONTHLY,
        base_salary=Decimal("3520.00"),
        time_bank=True,
        workdays=(1, 2, 3, 4, 5),
        entry_t=time(9, 0),
        break_start_t=time(12, 30),
        break_end_t=time(13, 30),
        exit_t=time(18, 0),
    ),
    EmployeeSpec(
        full_name="Eduarda Lima Rocha",
        email="eduarda.rocha@technova.com.br",
        code="TN005",
        pin="100005",
        profile="banco_negativo",
        salary_type=SalaryType.MONTHLY,
        base_salary=Decimal("3080.00"),
        time_bank=True,
        workdays=(1, 2, 3, 4, 5),
        entry_t=time(8, 0),
        break_start_t=time(12, 0),
        break_end_t=time(13, 0),
        exit_t=time(17, 0),
    ),
    EmployeeSpec(
        full_name="Felipe Augusto Pereira",
        email="felipe.pereira@technova.com.br",
        code="TN006",
        pin="100006",
        profile="horista_equilibrado",
        salary_type=SalaryType.HOURLY,
        base_salary=Decimal("32.00"),
        time_bank=False,
        workdays=(1, 2, 3, 4, 5, 6),
        entry_t=time(8, 0),
        break_start_t=time(12, 0),
        break_end_t=time(13, 0),
        exit_t=time(16, 0),
        sat_short=True,
    ),
    EmployeeSpec(
        full_name="Gabriela Martins Souza",
        email="gabriela.souza@technova.com.br",
        code="TN007",
        pin="100007",
        profile="esquecida",
        salary_type=SalaryType.MONTHLY,
        base_salary=Decimal("3300.00"),
        time_bank=False,
        workdays=(1, 2, 3, 4, 5),
        entry_t=time(8, 0),
        break_start_t=time(12, 0),
        break_end_t=time(13, 0),
        exit_t=time(17, 0),
    ),
    EmployeeSpec(
        full_name="Henrique Almeida Barbosa",
        email="henrique.barbosa@technova.com.br",
        code="TN008",
        pin="100008",
        profile="noturno",
        salary_type=SalaryType.MONTHLY,
        base_salary=Decimal("4180.00"),
        time_bank=False,
        workdays=(1, 2, 3, 4, 5),
        entry_t=time(22, 0),
        break_start_t=time(2, 0),
        break_end_t=time(3, 0),
        exit_t=time(6, 0),
        is_night_shift=True,
    ),
    EmployeeSpec(
        full_name="Isabela Ribeiro Cardoso",
        email="isabela.cardoso@technova.com.br",
        code="TN009",
        pin="100009",
        profile="externo_gps",
        salary_type=SalaryType.HOURLY,
        base_salary=Decimal("28.50"),
        time_bank=False,
        workdays=(2, 3, 4, 5, 6),
        entry_t=time(8, 0),
        break_start_t=time(12, 0),
        break_end_t=time(13, 0),
        exit_t=time(17, 0),
    ),
    EmployeeSpec(
        full_name="Joao Victor Nascimento",
        email="joao.nascimento@technova.com.br",
        code="TN010",
        pin="100010",
        profile="critico_faltas",
        salary_type=SalaryType.MONTHLY,
        base_salary=Decimal("2420.00"),
        time_bank=False,
        workdays=(1, 2, 3, 4, 5),
        entry_t=time(8, 0),
        break_start_t=time(12, 0),
        break_end_t=time(13, 0),
        exit_t=time(17, 0),
    ),
]


def _dow_schema(d: date) -> int:
    return (d.weekday() + 1) % 7


def _build_schedule_days(spec: EmployeeSpec) -> list[WorkScheduleDayInput]:
    days: list[WorkScheduleDayInput] = []
    for dow in range(7):
        if dow not in spec.workdays:
            days.append(WorkScheduleDayInput(day_of_week=dow, is_workday=False))
        elif spec.sat_short and dow == 6:
            days.append(
                WorkScheduleDayInput(
                    day_of_week=6,
                    is_workday=True,
                    expected_entry=time(8, 0),
                    expected_break_start=time(10, 0),
                    expected_break_end=time(10, 15),
                    expected_exit=time(12, 15),
                )
            )
        else:
            days.append(
                WorkScheduleDayInput(
                    day_of_week=dow,
                    is_workday=True,
                    expected_entry=spec.entry_t,
                    expected_break_start=spec.break_start_t,
                    expected_break_end=spec.break_end_t,
                    expected_exit=spec.exit_t,
                )
            )
    return days


def _jitter_coords(rng: random.Random, *, outside_geofence: bool = False) -> tuple[Decimal, Decimal]:
    if outside_geofence:
        # ~400m a ~1.5km fora do raio de 150m
        d_lat = Decimal(str(rng.uniform(0.004, 0.012) * rng.choice([-1, 1])))
        d_lng = Decimal(str(rng.uniform(0.004, 0.012) * rng.choice([-1, 1])))
    else:
        # ~5m a ~90m dentro do raio de 150m
        d_lat = Decimal(str(rng.uniform(-0.0006, 0.0006)))
        d_lng = Decimal(str(rng.uniform(-0.0006, 0.0006)))
    return (BASE_LAT + d_lat).quantize(Decimal("0.0000001")), (BASE_LNG + d_lng).quantize(Decimal("0.0000001"))


async def run_demo_seed() -> None:
    rng = random.Random(20261223)

    async with AsyncSessionLocal() as db:
        master, _ = await seed_master_admin(db)

        existing_org = (
            await db.execute(select(Organization).where(Organization.cnpj_or_doc == DEMO_ORG_CNPJ))
        ).scalar_one_or_none()
        if existing_org is not None:
            print(f"Organizacao demo '{existing_org.name}' ja existe (id={existing_org.id}). Nada alterado.")
            return

        org = Organization(
            name=DEMO_ORG_NAME,
            cnpj_or_doc=DEMO_ORG_CNPJ,
            timezone="America/Sao_Paulo",
            geofence_lat=BASE_LAT,
            geofence_lng=BASE_LNG,
            geofence_radius_meters=150,
            geofence_enforce=False,
            allow_pin_fallback=True,
            is_active=True,
        )
        db.add(org)
        await db.commit()
        await db.refresh(org)

        adm = await create_org_user(
            db,
            organization_id=org.id,
            payload=UserCreate(
                full_name="Marcos Vinicius Gestor",
                email="adm@technova.com.br",
                employee_code="ADM01",
                password="Admin123!",
                pin="100000",
                role=UserRole.ADM,
            ),
            actor_user_id=master.id,
        )

        totem = await create_org_user(
            db,
            organization_id=org.id,
            payload=UserCreate(
                full_name="Totem Portaria Principal",
                email="totem@technova.com.br",
                employee_code=None,
                password="Totem123!",
                pin=None,
                role=UserRole.TOTEM,
            ),
            actor_user_id=adm.id,
        )

        local_now = now_local(org.timezone)
        today = local_now.date()
        start_date = today - timedelta(days=29)
        tz = get_zoneinfo(org.timezone)

        users_by_code: dict[str, tuple[EmployeeSpec, object]] = {}
        for spec in EMPLOYEES:
            user = await create_org_user(
                db,
                organization_id=org.id,
                payload=UserCreate(
                    full_name=spec.full_name,
                    email=spec.email,
                    employee_code=spec.code,
                    password="Senha123!",
                    pin=spec.pin,
                    role=UserRole.FUNCIONARIO,
                ),
                actor_user_id=adm.id,
            )
            await create_work_schedule(
                db,
                user=user,
                payload=WorkScheduleCreate(
                    effective_from=start_date - timedelta(days=10),
                    tolerance_minutes_per_punch=5,
                    tolerance_minutes_daily=10,
                    salary_type=spec.salary_type,
                    base_salary_or_rate=spec.base_salary,
                    monthly_hours_divisor=220,
                    overtime_multiplier_weekday=Decimal("1.50"),
                    overtime_multiplier_holiday=Decimal("2.00"),
                    time_bank_enabled=spec.time_bank,
                    days=_build_schedule_days(spec),
                ),
                actor_user_id=adm.id,
            )
            users_by_code[spec.code] = (spec, user)

        # Gera todos os eventos de ponto nos ultimos 30 dias
        # Cada item: (ts_utc, user, spec, entry_type, auth_method, outside_geo)
        planned_punches: list[tuple[datetime, object, EmployeeSpec, PunchType, AuthMethod, bool]] = []
        gabriela_adjust_date: date | None = None
        bruno_override_date: date | None = None
        camila_sunday_done = False

        for day_offset in range(30):
            cur_date = start_date + timedelta(days=day_offset)
            dow = _dow_schema(cur_date)
            is_today = cur_date == today

            for spec, user in users_by_code.values():
                is_workday = dow in spec.workdays

                # Camila faz 1 plantao de domingo (Hora Extra 100%)
                if (
                    spec.profile == "horas_extras"
                    and dow == 0
                    and not is_today
                    and not camila_sunday_done
                    and day_offset >= 10
                ):
                    camila_sunday_done = True
                    for pt, t_local in [
                        (PunchType.ENTRADA, time(9, 2)),
                        (PunchType.SAIDA_INTERVALO, time(12, 0)),
                        (PunchType.RETORNO_INTERVALO, time(13, 0)),
                        (PunchType.SAIDA, time(15, 10)),
                    ]:
                        dt_utc = datetime.combine(cur_date, t_local, tzinfo=tz).astimezone(timezone.utc)
                        planned_punches.append((dt_utc, user, spec, pt, AuthMethod.FACIAL, False))
                    continue

                if not is_workday:
                    continue

                # Faltas programadas em dias passados
                if not is_today:
                    if spec.profile == "atrasos_frequentes" and day_offset == 12:
                        continue  # 1 falta Bruno
                    if spec.profile == "critico_faltas" and day_offset in (7, 19):
                        continue  # 2 faltas Joao Victor

                # Hoje: Joao Victor ainda nao bateu ponto (aparece como ATRASADO no dashboard)
                if is_today and spec.profile == "critico_faltas":
                    continue
                # Hoje: Henrique (turno noturno) comeca as 22h, entao hoje ainda nao bateu entrada;
                # mas a jornada de ontem (22h -> 06h de hoje) ja encerrou!
                if is_today and spec.is_night_shift:
                    continue

                # Define variacao de pontualidade (em minutos) por perfil
                entry_delta = 0
                bstart_delta = rng.randint(-3, 3)
                bend_delta = rng.randint(-3, 3)
                exit_delta = 0
                outside_geo = False

                if spec.profile == "pontual":
                    entry_delta = rng.randint(-3, 3)
                    exit_delta = rng.randint(-2, 4)
                elif spec.profile == "atrasos_frequentes":
                    if rng.random() < 0.65:
                        entry_delta = rng.randint(12, 42)
                    else:
                        entry_delta = rng.randint(0, 6)
                    exit_delta = rng.randint(-5, 5)
                    if not is_today and bruno_override_date is None and day_offset >= 15 and entry_delta >= 15:
                        bruno_override_date = cur_date
                elif spec.profile == "horas_extras":
                    entry_delta = rng.randint(-15, 2)
                    exit_delta = rng.randint(35, 95) if rng.random() < 0.7 else rng.randint(5, 25)
                elif spec.profile == "banco_positivo":
                    entry_delta = rng.randint(-12, 2)
                    exit_delta = rng.randint(15, 45) if rng.random() < 0.7 else rng.randint(-3, 10)
                elif spec.profile == "banco_negativo":
                    entry_delta = rng.randint(8, 28) if rng.random() < 0.55 else rng.randint(-2, 5)
                    exit_delta = rng.randint(-25, -5) if rng.random() < 0.4 else rng.randint(-4, 4)
                    outside_geo = rng.random() < 0.12
                elif spec.profile == "horista_equilibrado":
                    entry_delta = rng.randint(-5, 8)
                    exit_delta = rng.randint(-4, 30)
                elif spec.profile == "esquecida":
                    entry_delta = rng.randint(-4, 10)
                    exit_delta = rng.randint(-4, 12)
                elif spec.profile == "noturno":
                    entry_delta = rng.randint(-5, 8)
                    exit_delta = rng.randint(-3, 20)
                elif spec.profile == "externo_gps":
                    entry_delta = rng.randint(-6, 18)
                    exit_delta = rng.randint(-5, 25)
                    outside_geo = rng.random() < 0.35 or is_today
                elif spec.profile == "critico_faltas":
                    entry_delta = rng.randint(18, 55) if rng.random() < 0.75 else rng.randint(2, 10)
                    exit_delta = rng.randint(-20, 4)

                # Monta horarios base do dia
                if spec.sat_short and dow == 6:
                    day_punches = [
                        (PunchType.ENTRADA, datetime.combine(cur_date, time(8, 0), tzinfo=tz) + timedelta(minutes=entry_delta)),
                        (PunchType.SAIDA_INTERVALO, datetime.combine(cur_date, time(10, 0), tzinfo=tz) + timedelta(minutes=bstart_delta)),
                        (PunchType.RETORNO_INTERVALO, datetime.combine(cur_date, time(10, 15), tzinfo=tz) + timedelta(minutes=bend_delta)),
                        (PunchType.SAIDA, datetime.combine(cur_date, time(12, 15), tzinfo=tz) + timedelta(minutes=exit_delta)),
                    ]
                elif spec.is_night_shift:
                    next_d = cur_date + timedelta(days=1)
                    day_punches = [
                        (PunchType.ENTRADA, datetime.combine(cur_date, time(22, 0), tzinfo=tz) + timedelta(minutes=entry_delta)),
                        (PunchType.SAIDA_INTERVALO, datetime.combine(next_d, time(2, 0), tzinfo=tz) + timedelta(minutes=bstart_delta)),
                        (PunchType.RETORNO_INTERVALO, datetime.combine(next_d, time(3, 0), tzinfo=tz) + timedelta(minutes=bend_delta)),
                        (PunchType.SAIDA, datetime.combine(next_d, time(6, 0), tzinfo=tz) + timedelta(minutes=exit_delta)),
                    ]
                else:
                    day_punches = [
                        (PunchType.ENTRADA, datetime.combine(cur_date, spec.entry_t, tzinfo=tz) + timedelta(minutes=entry_delta)),
                        (PunchType.SAIDA_INTERVALO, datetime.combine(cur_date, spec.break_start_t, tzinfo=tz) + timedelta(minutes=bstart_delta)),
                        (PunchType.RETORNO_INTERVALO, datetime.combine(cur_date, spec.break_end_t, tzinfo=tz) + timedelta(minutes=bend_delta)),
                        (PunchType.SAIDA, datetime.combine(cur_date, spec.exit_t, tzinfo=tz) + timedelta(minutes=exit_delta)),
                    ]

                # Gabriela esquece a SAIDA em 2 dias passados: 1 sera ajustado, 1 fica como alerta pendente
                if spec.profile == "esquecida" and not is_today:
                    if day_offset in (14, 15, 16) and gabriela_adjust_date is None:
                        gabriela_adjust_date = cur_date
                        day_punches = day_punches[:3]
                    elif day_offset == 25:
                        day_punches = day_punches[:3]  # fica INCOMPLETE para alerta no dashboard

                for pt, dt_local in day_punches:
                    # Nao registra batidas no futuro em relacao ao relogio atual do servidor
                    if dt_local > local_now - timedelta(minutes=2):
                        continue
                    # Hoje, coloca Eduarda em intervalo se ja passou das 10h para variar status no dashboard
                    if is_today and spec.profile == "banco_negativo" and pt == PunchType.ENTRADA:
                        pass
                    method = AuthMethod.FACIAL if rng.random() < 0.78 else AuthMethod.PIN
                    punch_outside = outside_geo and (pt == PunchType.ENTRADA)
                    planned_punches.append(
                        (dt_local.astimezone(timezone.utc), user, spec, pt, method, punch_outside)
                    )

        # Ordena estritamente por timestamp UTC para NSR cronologico
        planned_punches.sort(key=lambda item: item[0])

        print(f"Inserindo {len(planned_punches)} batidas cronologicas para 10 funcionarios (30 dias)...")
        for ts_utc, user, spec, entry_type, auth_method, outside_geo in planned_punches:
            lat, lng = _jitter_coords(rng, outside_geofence=outside_geo)
            use_totem = rng.random() < 0.65
            actor_id = totem.id if use_totem else user.id
            confidence = (
                Decimal(str(round(rng.uniform(0.74, 0.96), 4)))
                if auth_method == AuthMethod.FACIAL
                else None
            )
            await register_time_entry(
                db,
                organization_id=org.id,
                target_user=user,
                actor_user_id=actor_id,
                auth_method=auth_method,
                latitude=lat,
                longitude=lng,
                geo_accuracy_meters=Decimal(str(round(rng.uniform(6.0, 22.0), 2))),
                requested_entry_type=entry_type,
                recorded_at_utc_override=ts_utc,
                pin_for_verification=spec.pin if auth_method == AuthMethod.PIN else None,
                facial_confidence=confidence,
                device_fingerprint="PontoSync-Totem-Android/1.0" if use_totem else "Chrome/Web",
            )

        # Aplica 2 ajustes auditados realistas (ADD_MISSING + OVERRIDE_TIME)
        _, gabriela_user = users_by_code["TN007"]
        if gabriela_adjust_date is not None:
            await create_time_entry_adjustment(
                db,
                organization_id=org.id,
                actor_user_id=adm.id,
                payload=TimeEntryAdjustmentCreate(
                    user_id=gabriela_user.id,
                    work_date=gabriela_adjust_date,
                    entry_type=PunchType.SAIDA,
                    action=AdjustmentAction.ADD_MISSING,
                    adjusted_time_local=time(17, 5),
                    reason="Colaboradora esqueceu de bater saida apos reuniao com cliente; horario confirmado pela portaria.",
                ),
            )

        _, bruno_user = users_by_code["TN002"]
        if bruno_override_date is not None:
            orig_entry = (
                await db.execute(
                    select(TimeEntry).where(
                        TimeEntry.organization_id == org.id,
                        TimeEntry.user_id == bruno_user.id,
                        TimeEntry.work_date == bruno_override_date,
                        TimeEntry.entry_type == PunchType.ENTRADA,
                    )
                )
            ).scalar_one_or_none()
            if orig_entry is not None:
                await create_time_entry_adjustment(
                    db,
                    organization_id=org.id,
                    actor_user_id=adm.id,
                    payload=TimeEntryAdjustmentCreate(
                        user_id=bruno_user.id,
                        work_date=bruno_override_date,
                        entry_type=PunchType.ENTRADA,
                        action=AdjustmentAction.OVERRIDE_TIME,
                        original_entry_id=orig_entry.id,
                        adjusted_time_local=time(8, 0),
                        reason="Atraso abonado mediante apresentacao de declaracao medica matinal.",
                    ),
                )

        # Recalcula todos os 30 dias (garante calculo de faltas ABSENT e folgas DAY_OFF)
        recalc_count = await recalculate_period(
            db,
            organization_id=org.id,
            start_date=start_date,
            end_date=today,
        )

        total_entries, is_valid, broken_nsr, details = await verify_organization_chain(
            db, organization_id=org.id
        )
        print("=" * 65)
        print(f"EMPRESA CRIADA: {org.name} (CNPJ: {org.cnpj_or_doc})")
        print(f"PERIODO: {start_date.isoformat()} a {today.isoformat()} (30 dias)")
        print(f"BATIDAS INSERIDAS: {total_entries} | CADEIA SHA-256: {'VALIDA' if is_valid else f'QUEBRADA NSR {broken_nsr}'}")
        print(f"RESUMOS DIARIOS RECALCULADOS: {recalc_count}")
        print(f"DETALHES INTEGRIDADE: {details}")
        print("CREDENCIAIS:")
        print("  ADM:   adm@technova.com.br / Admin123! (PIN: 100000)")
        print("  TOTEM: totem@technova.com.br / Totem123!")
        print("  FUNCS: TN001..TN010 / Senha123! (PINs: 100001..100010)")
        print("=" * 65)


if __name__ == "__main__":
    asyncio.run(run_demo_seed())

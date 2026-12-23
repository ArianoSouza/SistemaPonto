import asyncio
import uuid
from datetime import date, datetime, time, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.enums import AuthMethod, DailySummaryStatus, PunchType, SalaryType
from app.models.schedule import WorkSchedule, WorkScheduleDay
from app.models.user import User
from app.services.calculation_service import calculate_day_pure
from app.services.punch_service import register_time_entry
from app.services.realtime_service import RealtimeBroadcaster
from app.services.seed_service import seed_master_admin

SP_TZ = ZoneInfo("America/Sao_Paulo")


def _make_schedule(
    *,
    salary_type: SalaryType = SalaryType.MONTHLY,
    base_salary: Decimal = Decimal("2200.00"),
    divisor: int = 220,
    time_bank_enabled: bool = False,
    tol_punch: int = 5,
    tol_daily: int = 10,
) -> tuple[WorkSchedule, WorkScheduleDay]:
    sched = WorkSchedule(
        id=uuid.uuid4(),
        organization_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        effective_from=date(2026, 1, 1),
        tolerance_minutes_per_punch=tol_punch,
        tolerance_minutes_daily=tol_daily,
        salary_type=salary_type,
        base_salary_or_rate=base_salary,
        monthly_hours_divisor=divisor,
        overtime_multiplier_weekday=Decimal("1.50"),
        overtime_multiplier_holiday=Decimal("2.00"),
        time_bank_enabled=time_bank_enabled,
    )
    day = WorkScheduleDay(
        id=uuid.uuid4(),
        work_schedule_id=sched.id,
        day_of_week=1,  # Segunda
        is_workday=True,
        expected_entry=time(8, 0),
        expected_break_start=time(12, 0),
        expected_break_end=time(13, 0),
        expected_exit=time(17, 0),
        expected_work_minutes=480,
    )
    return sched, day


def _dt(y: int, m: int, d: int, hh: int, mm: int) -> datetime:
    return datetime(y, m, d, hh, mm, tzinfo=SP_TZ)


def test_calc_exact_workday_zero_balance() -> None:
    sched, day = _make_schedule()
    res = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 10),
        punches_by_type_local={
            PunchType.ENTRADA: _dt(2026, 8, 10, 8, 0),
            PunchType.SAIDA_INTERVALO: _dt(2026, 8, 10, 12, 0),
            PunchType.RETORNO_INTERVALO: _dt(2026, 8, 10, 13, 0),
            PunchType.SAIDA: _dt(2026, 8, 10, 17, 0),
        },
        schedule=sched,
        schedule_day=day,
    )
    assert res.status == DailySummaryStatus.COMPLETE
    assert res.worked_minutes == 480
    assert res.balance_minutes == 0
    assert res.overtime_50_minutes == 0
    assert res.late_minutes == 0
    assert res.estimated_pay_amount == Decimal("0.00")
    assert res.estimated_deduction_amount == Decimal("0.00")


def test_calc_clt_tolerance_within_and_exceeded() -> None:
    sched, day = _make_schedule()

    # 1) Dentro da tolerancia CLT (4 min entrada + 4 min saida = 8 min <= 10 e cada <= 5) -> zero extra
    res_within = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 10),
        punches_by_type_local={
            PunchType.ENTRADA: _dt(2026, 8, 10, 7, 56),
            PunchType.SAIDA_INTERVALO: _dt(2026, 8, 10, 12, 0),
            PunchType.RETORNO_INTERVALO: _dt(2026, 8, 10, 13, 0),
            PunchType.SAIDA: _dt(2026, 8, 10, 17, 4),
        },
        schedule=sched,
        schedule_day=day,
    )
    assert res_within.worked_minutes == 488
    assert res_within.balance_minutes == 0
    assert res_within.overtime_50_minutes == 0
    assert res_within.estimated_pay_amount == Decimal("0.00")

    # 2) Ultrapassou 5 min em uma unica marcacao (6 min na saida) -> computa integralmente os 6 min!
    res_exceed_punch = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 10),
        punches_by_type_local={
            PunchType.ENTRADA: _dt(2026, 8, 10, 8, 0),
            PunchType.SAIDA_INTERVALO: _dt(2026, 8, 10, 12, 0),
            PunchType.RETORNO_INTERVALO: _dt(2026, 8, 10, 13, 0),
            PunchType.SAIDA: _dt(2026, 8, 10, 17, 6),
        },
        schedule=sched,
        schedule_day=day,
    )
    assert res_exceed_punch.balance_minutes == 6
    assert res_exceed_punch.overtime_50_minutes == 6
    # Valor-hora = 2200/220 = R$ 10,00; 6/60 * 10 * 1.50 = R$ 1,50
    assert res_exceed_punch.estimated_pay_amount == Decimal("1.50")

    # 3) Ultrapassou 10 min diarios (4+4+4 = 12 min) -> computa integralmente os 12 min!
    res_exceed_daily = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 10),
        punches_by_type_local={
            PunchType.ENTRADA: _dt(2026, 8, 10, 7, 56),
            PunchType.SAIDA_INTERVALO: _dt(2026, 8, 10, 12, 4),
            PunchType.RETORNO_INTERVALO: _dt(2026, 8, 10, 13, 0),
            PunchType.SAIDA: _dt(2026, 8, 10, 17, 4),
        },
        schedule=sched,
        schedule_day=day,
    )
    assert res_exceed_daily.balance_minutes == 12
    assert res_exceed_daily.overtime_50_minutes == 12
    # 12/60 * 10 * 1.50 = R$ 3,00
    assert res_exceed_daily.estimated_pay_amount == Decimal("3.00")


def test_calc_overtime_50_100_deduction_hourly_and_time_bank() -> None:
    # 1) Hora extra 50% (60 min -> R$ 15,00)
    sched, day = _make_schedule(salary_type=SalaryType.MONTHLY, base_salary=Decimal("2200.00"))
    res_ot50 = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 10),
        punches_by_type_local={
            PunchType.ENTRADA: _dt(2026, 8, 10, 8, 0),
            PunchType.SAIDA_INTERVALO: _dt(2026, 8, 10, 12, 0),
            PunchType.RETORNO_INTERVALO: _dt(2026, 8, 10, 13, 0),
            PunchType.SAIDA: _dt(2026, 8, 10, 18, 0),
        },
        schedule=sched,
        schedule_day=day,
    )
    assert res_ot50.overtime_50_minutes == 60
    assert res_ot50.estimated_pay_amount == Decimal("15.00")

    # 2) Hora extra 100% em domingo/folga (120 min * R$ 10 * 2.00 = R$ 40,00)
    sunday = WorkScheduleDay(
        id=uuid.uuid4(),
        work_schedule_id=sched.id,
        day_of_week=0,
        is_workday=False,
        expected_work_minutes=0,
    )
    res_ot100 = calculate_day_pure(
        work_date=date(2026, 8, 9),
        today_local=date(2026, 8, 10),
        punches_by_type_local={
            PunchType.ENTRADA: _dt(2026, 8, 9, 9, 0),
            PunchType.SAIDA: _dt(2026, 8, 9, 11, 0),
        },
        schedule=sched,
        schedule_day=sunday,
    )
    assert res_ot100.overtime_100_minutes == 120
    assert res_ot100.estimated_pay_amount == Decimal("40.00")

    # 3) Atraso com valor-hora HOURLY (R$ 33,33/h, 30 min de atraso -> R$ 16,67 arredondado HALF_UP)
    sched_h, day_h = _make_schedule(salary_type=SalaryType.HOURLY, base_salary=Decimal("33.33"))
    res_late = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 10),
        punches_by_type_local={
            PunchType.ENTRADA: _dt(2026, 8, 10, 8, 30),
            PunchType.SAIDA_INTERVALO: _dt(2026, 8, 10, 12, 0),
            PunchType.RETORNO_INTERVALO: _dt(2026, 8, 10, 13, 0),
            PunchType.SAIDA: _dt(2026, 8, 10, 17, 0),
        },
        schedule=sched_h,
        schedule_day=day_h,
    )
    assert res_late.late_minutes == 30
    assert res_late.balance_minutes == -30
    assert res_late.estimated_deduction_amount == Decimal("16.67")
    assert res_late.estimated_pay_amount == Decimal("0.00")

    # 4) Modo Banco de Horas ativo -> acumula saldo em minutos sem pagamento direto no dia
    sched_tb, day_tb = _make_schedule(time_bank_enabled=True)
    res_tb = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 10),
        punches_by_type_local={
            PunchType.ENTRADA: _dt(2026, 8, 10, 8, 0),
            PunchType.SAIDA_INTERVALO: _dt(2026, 8, 10, 12, 0),
            PunchType.RETORNO_INTERVALO: _dt(2026, 8, 10, 13, 0),
            PunchType.SAIDA: _dt(2026, 8, 10, 18, 0),
        },
        schedule=sched_tb,
        schedule_day=day_tb,
    )
    assert res_tb.balance_minutes == 60
    assert res_tb.overtime_50_minutes == 60
    assert res_tb.estimated_pay_amount == Decimal("0.00")

    # 5) Falta integral em dia passado -> ABSENT com desconto de 8h = R$ 80,00
    res_absent = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 11),
        punches_by_type_local={},
        schedule=sched,
        schedule_day=day,
    )
    assert res_absent.status == DailySummaryStatus.ABSENT
    assert res_absent.late_minutes == 480
    assert res_absent.estimated_deduction_amount == Decimal("80.00")


def test_calc_flexible_break_intern_clt_tolerance() -> None:
    """Estagiario 08:00-14:00 com 15 min de intervalo flexivel (carga liquida prevista = 345 min)."""
    sched, _ = _make_schedule(
        salary_type=SalaryType.MONTHLY,
        base_salary=Decimal("1500.00"),
        divisor=150,
    )
    intern_day = WorkScheduleDay(
        id=uuid.uuid4(),
        work_schedule_id=sched.id,
        day_of_week=1,
        is_workday=True,
        expected_entry=time(8, 0),
        expected_break_start=None,
        expected_break_end=None,
        expected_break_minutes=15,
        expected_exit=time(14, 0),
        expected_work_minutes=345,
    )

    # 1) Tira 15 min em horario livre (10:20-10:35) -> 345 min trabalhados, saldo 0
    res_exact = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 10),
        punches_by_type_local={
            PunchType.ENTRADA: _dt(2026, 8, 10, 8, 0),
            PunchType.SAIDA_INTERVALO: _dt(2026, 8, 10, 10, 20),
            PunchType.RETORNO_INTERVALO: _dt(2026, 8, 10, 10, 35),
            PunchType.SAIDA: _dt(2026, 8, 10, 14, 0),
        },
        schedule=sched,
        schedule_day=intern_day,
    )
    assert res_exact.status == DailySummaryStatus.COMPLETE
    assert res_exact.worked_minutes == 345
    assert res_exact.balance_minutes == 0

    # 2) Tira 15 min as 11:15-11:30 + varia +3m na entrada e +2m na saida -> tolerancia CLT preservada!
    res_tol = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 10),
        punches_by_type_local={
            PunchType.ENTRADA: _dt(2026, 8, 10, 8, 3),
            PunchType.SAIDA_INTERVALO: _dt(2026, 8, 10, 11, 15),
            PunchType.RETORNO_INTERVALO: _dt(2026, 8, 10, 11, 30),
            PunchType.SAIDA: _dt(2026, 8, 10, 14, 2),
        },
        schedule=sched,
        schedule_day=intern_day,
    )
    assert res_tol.worked_minutes == 344
    assert res_tol.balance_minutes == 0
    assert res_tol.late_minutes == 0

    # 3) Tira 23 min de pausa (excedeu 8 min > 5 min tolerancia) -> computa 8 min de atraso
    res_long_break = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 10),
        punches_by_type_local={
            PunchType.ENTRADA: _dt(2026, 8, 10, 8, 0),
            PunchType.SAIDA_INTERVALO: _dt(2026, 8, 10, 10, 0),
            PunchType.RETORNO_INTERVALO: _dt(2026, 8, 10, 10, 23),
            PunchType.SAIDA: _dt(2026, 8, 10, 14, 0),
        },
        schedule=sched,
        schedule_day=intern_day,
    )
    assert res_long_break.worked_minutes == 337
    assert res_long_break.balance_minutes == -8
    assert res_long_break.late_minutes == 8


@pytest.mark.asyncio
async def test_realtime_broadcaster_tenant_isolation() -> None:
    broadcaster = RealtimeBroadcaster()
    org_a = uuid.uuid4()
    org_b = uuid.uuid4()

    gen_a = broadcaster.subscribe(org_a, heartbeat_seconds=5)
    gen_b = broadcaster.subscribe(org_b, heartbeat_seconds=5)

    first_a = await anext(gen_a)
    first_b = await anext(gen_b)
    assert "event: connected" in first_a
    assert "event: connected" in first_b

    await broadcaster.publish(org_a, "punch_recorded", {"user": "Joao"})

    msg_a = await asyncio.wait_for(anext(gen_a), timeout=1.0)
    assert "event: punch_recorded" in msg_a
    assert "Joao" in msg_a

    # Org B nao deve receber evento da Org A
    with pytest.raises(asyncio.TimeoutError):
        await asyncio.wait_for(anext(gen_b), timeout=0.15)

    await gen_a.aclose()
    await gen_b.aclose()


async def _login_headers(client: AsyncClient, email: str, password: str) -> dict[str, str]:
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


@pytest.mark.asyncio
async def test_dashboard_live_kpis_my_summary_and_isolation(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    await seed_master_admin(db_session)
    master_h = await _login_headers(client, settings.seed_master_email, settings.seed_master_password)

    org_a = (
        await client.post(
            "/api/v1/admin/organizations",
            headers=master_h,
            json={"name": "Tech Alpha", "cnpj_or_doc": "91.000.000/0001-91"},
        )
    ).json()["id"]
    org_b = (
        await client.post(
            "/api/v1/admin/organizations",
            headers=master_h,
            json={"name": "Tech Beta", "cnpj_or_doc": "92.000.000/0001-92"},
        )
    ).json()["id"]

    await client.post(
        f"/api/v1/admin/organizations/{org_a}/admins",
        headers=master_h,
        json={"full_name": "Adm Alpha", "email": "adma@dash.com.br", "password": "Password123!"},
    )
    await client.post(
        f"/api/v1/admin/organizations/{org_b}/admins",
        headers=master_h,
        json={"full_name": "Adm Beta", "email": "admb@dash.com.br", "password": "Password123!"},
    )

    adm_a_h = await _login_headers(client, "adma@dash.com.br", "Password123!")
    adm_b_h = await _login_headers(client, "admb@dash.com.br", "Password123!")

    emp_a_id = (
        await client.post(
            "/api/v1/users",
            headers=adm_a_h,
            json={
                "full_name": "Carlos Dev",
                "email": "carlos@dash.com.br",
                "employee_code": "D001",
                "password": "Password123!",
                "pin": "555666",
            },
        )
    ).json()["id"]
    emp_a_h = await _login_headers(client, "carlos@dash.com.br", "Password123!")

    # Configura jornada de R$ 2.200/mes (R$ 10/h), 8h/dia seg-sex
    days = [
        {"day_of_week": d, "is_workday": False}
        if d in (0, 6)
        else {
            "day_of_week": d,
            "is_workday": True,
            "expected_entry": "08:00:00",
            "expected_break_start": "12:00:00",
            "expected_break_end": "13:00:00",
            "expected_exit": "17:00:00",
        }
        for d in range(7)
    ]
    sched_resp = await client.post(
        f"/api/v1/users/{emp_a_id}/schedules",
        headers=adm_a_h,
        json={
            "effective_from": "2026-01-01",
            "salary_type": "MONTHLY",
            "base_salary_or_rate": "2200.00",
            "monthly_hours_divisor": 220,
            "overtime_multiplier_weekday": "1.50",
            "overtime_multiplier_holiday": "2.00",
            "time_bank_enabled": False,
            "days": days,
        },
    )
    assert sched_resp.status_code == 201, sched_resp.text

    user_a = (await db_session.execute(select(User).where(User.id == emp_a_id))).scalar_one()

    # Simula dia 2026-08-10 (segunda-feira) com 1 hora extra (08:00-12:00 / 13:00-18:00 BRT)
    # Em UTC (-03:00): 11:00, 15:00, 16:00, 21:00
    for ts in [
        datetime(2026, 8, 10, 11, 0, tzinfo=timezone.utc),
        datetime(2026, 8, 10, 15, 0, tzinfo=timezone.utc),
        datetime(2026, 8, 10, 16, 0, tzinfo=timezone.utc),
        datetime(2026, 8, 10, 21, 0, tzinfo=timezone.utc),
    ]:
        await register_time_entry(
            db_session,
            organization_id=user_a.organization_id,
            target_user=user_a,
            actor_user_id=user_a.id,
            auth_method=AuthMethod.PIN,
            latitude=Decimal("-23.5505200"),
            longitude=Decimal("-46.6333080"),
            recorded_at_utc_override=ts,
            pin_for_verification="555666",
        )

    # Dashboard da Org A em 2026-08-10 deve mostrar Carlos ENCERRADO + R$ 15,00 previsto a pagar
    dash_a = await client.get("/api/v1/dashboard/summary?ref_date=2026-08-10", headers=adm_a_h)
    assert dash_a.status_code == 200, dash_a.text
    body_a = dash_a.json()
    assert body_a["kpis"]["finished_today"] == 1
    assert body_a["kpis"]["month_overtime_minutes"] == 60
    assert body_a["kpis"]["month_estimated_pay_amount"] == "15.00"
    carlos_row = next(r for r in body_a["employees"] if r["user_id"] == emp_a_id)
    assert carlos_row["live_status"] == "ENCERRADO"
    assert carlos_row["today_worked_minutes"] == 540
    assert carlos_row["month_estimated_pay_amount"] == "15.00"

    # Relatorio pessoal do funcionario (/reports/my-summary)
    my_sum = await client.get(
        "/api/v1/reports/my-summary?start_date=2026-08-01&end_date=2026-08-31",
        headers=emp_a_h,
    )
    assert my_sum.status_code == 200, my_sum.text
    assert my_sum.json()["total_worked_minutes"] == 540
    assert my_sum.json()["total_overtime_50_minutes"] == 60
    assert my_sum.json()["total_estimated_pay_amount"] == "15.00"

    # RBAC e isolamento: FUNCIONARIO nao acessa dashboard; ADM Beta nao ve dados da Alpha
    assert (await client.get("/api/v1/dashboard/summary", headers=emp_a_h)).status_code == 403
    dash_b = (await client.get("/api/v1/dashboard/summary?ref_date=2026-08-10", headers=adm_b_h)).json()
    assert dash_b["kpis"]["month_overtime_minutes"] == 0
    assert all(r["user_id"] != emp_a_id for r in dash_b["employees"])

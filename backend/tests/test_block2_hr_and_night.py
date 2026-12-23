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
from app.services.seed_service import seed_master_admin

SP_TZ = ZoneInfo("America/Sao_Paulo")


async def _login_headers(client: AsyncClient, email: str, password: str) -> dict[str, str]:
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_clt_night_shift_premium_calculation() -> None:
    """CLT Art. 73: 22:00-02:00 + 03:00-06:00 -> 360 min noturnos (22h-05h), hora reduzida 52.5m + 20%."""
    sched = WorkSchedule(
        id=uuid.uuid4(),
        organization_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        effective_from=date(2026, 1, 1),
        tolerance_minutes_per_punch=5,
        tolerance_minutes_daily=10,
        salary_type=SalaryType.HOURLY,
        base_salary_or_rate=Decimal("21.00"),
        monthly_hours_divisor=220,
        overtime_multiplier_weekday=Decimal("1.50"),
        overtime_multiplier_holiday=Decimal("2.00"),
        time_bank_enabled=True,  # mesmo com Banco de Horas ativo, adicional noturno e pago em folha!
    )
    night_day = WorkScheduleDay(
        id=uuid.uuid4(),
        work_schedule_id=sched.id,
        day_of_week=1,
        is_workday=True,
        expected_entry=time(22, 0),
        expected_break_start=time(2, 0),
        expected_break_end=time(3, 0),
        expected_exit=time(6, 0),
        expected_work_minutes=420,
    )

    res = calculate_day_pure(
        work_date=date(2026, 8, 10),
        today_local=date(2026, 8, 11),
        punches_by_type_local={
            PunchType.ENTRADA: datetime(2026, 8, 10, 22, 0, tzinfo=SP_TZ),
            PunchType.SAIDA_INTERVALO: datetime(2026, 8, 11, 2, 0, tzinfo=SP_TZ),
            PunchType.RETORNO_INTERVALO: datetime(2026, 8, 11, 3, 0, tzinfo=SP_TZ),
            PunchType.SAIDA: datetime(2026, 8, 11, 6, 0, tzinfo=SP_TZ),
        },
        schedule=sched,
        schedule_day=night_day,
    )
    assert res.status == DailySummaryStatus.COMPLETE
    assert res.worked_minutes == 420
    assert res.balance_minutes == 0
    assert res.night_minutes == 360  # 22h-02h (240m) + 03h-05h (120m)
    # (360 / 52.5) * 21.00 * 0.20 = 28.80 exato em Decimal
    assert res.estimated_night_premium_amount == Decimal("28.80")
    assert res.estimated_pay_amount == Decimal("28.80")


@pytest.mark.asyncio
async def test_holidays_justified_absences_period_locks_and_month_detail(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    await seed_master_admin(db_session)
    master_h = await _login_headers(client, settings.seed_master_email, settings.seed_master_password)

    org_a = (
        await client.post(
            "/api/v1/admin/organizations",
            headers=master_h,
            json={"name": "RH Alpha", "cnpj_or_doc": "81.000.000/0001-81"},
        )
    ).json()["id"]
    org_b = (
        await client.post(
            "/api/v1/admin/organizations",
            headers=master_h,
            json={"name": "RH Beta", "cnpj_or_doc": "82.000.000/0001-82"},
        )
    ).json()["id"]

    await client.post(
        f"/api/v1/admin/organizations/{org_a}/admins",
        headers=master_h,
        json={"full_name": "Adm Alpha", "email": "adm@rha.com.br", "password": "Password123!"},
    )
    await client.post(
        f"/api/v1/admin/organizations/{org_b}/admins",
        headers=master_h,
        json={"full_name": "Adm Beta", "email": "adm@rhb.com.br", "password": "Password123!"},
    )
    adm_a_h = await _login_headers(client, "adm@rha.com.br", "Password123!")
    adm_b_h = await _login_headers(client, "adm@rhb.com.br", "Password123!")

    emp_id = (
        await client.post(
            "/api/v1/users",
            headers=adm_a_h,
            json={
                "full_name": "Patricia Alves",
                "email": "patricia@rha.com.br",
                "employee_code": "P01",
                "password": "Password123!",
                "pin": "554433",
            },
        )
    ).json()["id"]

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
    await client.post(
        f"/api/v1/users/{emp_id}/schedules",
        headers=adm_a_h,
        json={
            "effective_from": "2026-01-01",
            "salary_type": "MONTHLY",
            "base_salary_or_rate": "2200.00",  # R$ 10,00/h
            "monthly_hours_divisor": 220,
            "overtime_multiplier_weekday": "1.50",
            "overtime_multiplier_holiday": "2.00",
            "time_bank_enabled": False,
            "days": days,
        },
    )

    user = (await db_session.execute(select(User).where(User.id == emp_id))).scalar_one()

    # 1) Feriado numa segunda-feira (2026-09-07): trabalha 4h -> HE 100% = R$ 80,00!
    seed_br = await client.post("/api/v1/hr/holidays/seed-brazil?year=2026", headers=adm_a_h)
    assert seed_br.status_code == 200
    assert "9 feriado" in seed_br.json()["message"]

    for ts in [
        datetime(2026, 9, 7, 11, 0, tzinfo=timezone.utc),  # 08:00 BRT
        datetime(2026, 9, 7, 13, 0, tzinfo=timezone.utc),  # 10:00 BRT
        datetime(2026, 9, 7, 14, 0, tzinfo=timezone.utc),  # 11:00 BRT
        datetime(2026, 9, 7, 16, 0, tzinfo=timezone.utc),  # 13:00 BRT -> 4h trabalhadas no feriado!
    ]:
        await register_time_entry(
            db_session,
            organization_id=user.organization_id,
            target_user=user,
            actor_user_id=user.id,
            auth_method=AuthMethod.PIN,
            latitude=Decimal("-23.5505200"),
            longitude=Decimal("-46.6333080"),
            recorded_at_utc_override=ts,
            pin_for_verification="554433",
        )

    # 2) Recalcula 2026-09-08 (sem batida -> ABSENT com desconto R$ 80,00) e depois abona via ATESTADO
    await client.post(
        "/api/v1/dashboard/recalculate",
        headers=adm_a_h,
        json={"start_date": "2026-09-07", "end_date": "2026-09-08", "user_id": emp_id},
    )
    detail_before = (
        await client.get(
            f"/api/v1/dashboard/employees/{emp_id}/month?year=2026&month=9",
            headers=adm_a_h,
        )
    ).json()
    day7 = next(d for d in detail_before["days"] if d["work_date"] == "2026-09-07")
    day8 = next(d for d in detail_before["days"] if d["work_date"] == "2026-09-08")
    assert day7["is_holiday"] is True
    assert day7["overtime_100_minutes"] == 240
    assert day7["estimated_pay_amount"] == "80.00"
    assert day8["status"] == "ABSENT"
    assert day8["estimated_deduction_amount"] == "80.00"

    # Lanca atestado para 2026-09-08 -> vira JUSTIFIED com desconto 0.00
    abs_resp = await client.post(
        "/api/v1/hr/absences",
        headers=adm_a_h,
        json={
            "user_id": emp_id,
            "start_date": "2026-09-08",
            "end_date": "2026-09-08",
            "absence_type": "ATESTADO",
            "reason": "Atestado medico de 1 dia entregue ao RH",
        },
    )
    assert abs_resp.status_code == 201, abs_resp.text

    detail_after = (
        await client.get(
            f"/api/v1/dashboard/employees/{emp_id}/month?year=2026&month=9",
            headers=adm_a_h,
        )
    ).json()
    day8_after = next(d for d in detail_after["days"] if d["work_date"] == "2026-09-08")
    assert day8_after["status"] == "JUSTIFIED"
    assert day8_after["absence_type"] == "ATESTADO"
    assert day8_after["estimated_deduction_amount"] == "0.00"

    # 3) Fechamento de competencia 09/2026 bloqueia novos ajustes, abonos e feriados (409)
    lock_resp = await client.post(
        "/api/v1/hr/period-locks",
        headers=adm_a_h,
        json={"year": 2026, "month": 9, "notes": "Fechamento folha setembro"},
    )
    assert lock_resp.status_code == 201, lock_resp.text

    blocked_adj = await client.post(
        "/api/v1/adjustments",
        headers=adm_a_h,
        json={
            "user_id": emp_id,
            "work_date": "2026-09-10",
            "entry_type": "SAIDA",
            "action": "ADD_MISSING",
            "adjusted_time_local": "17:00:00",
            "reason": "Tentativa em mes fechado",
        },
    )
    assert blocked_adj.status_code == 409

    blocked_abs = await client.post(
        "/api/v1/hr/absences",
        headers=adm_a_h,
        json={
            "user_id": emp_id,
            "start_date": "2026-09-10",
            "end_date": "2026-09-10",
            "absence_type": "ABONO_GESTOR",
            "reason": "Tentativa de abono em mes fechado",
        },
    )
    assert blocked_abs.status_code == 409

    # Isolamento multi-tenant: ADM Beta NAO ve detalhe da Patricia nem travas/feriados da Alpha
    assert (
        await client.get(
            f"/api/v1/dashboard/employees/{emp_id}/month?year=2026&month=9",
            headers=adm_b_h,
        )
    ).status_code == 404
    assert (await client.get("/api/v1/hr/period-locks", headers=adm_b_h)).json() == []
    assert (await client.delete("/api/v1/hr/period-locks/2026/9", headers=adm_b_h)).status_code == 404

    # Reabrir competencia libera ajustes novamente
    reopen = await client.delete("/api/v1/hr/period-locks/2026/9", headers=adm_a_h)
    assert reopen.status_code == 200
    unblocked_adj = await client.post(
        "/api/v1/adjustments",
        headers=adm_a_h,
        json={
            "user_id": emp_id,
            "work_date": "2026-09-10",
            "entry_type": "SAIDA",
            "action": "ADD_MISSING",
            "adjusted_time_local": "17:00:00",
            "reason": "Ajuste apos reabertura da competencia",
        },
    )
    assert unblocked_adj.status_code == 201

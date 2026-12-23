from datetime import datetime, timezone
from decimal import Decimal

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, settings
from app.models.enums import AuthMethod
from app.models.punch import TimeEntry
from app.models.user import User
from app.services.punch_service import register_time_entry
from app.services.seed_service import seed_master_admin


async def _login_headers(client: AsyncClient, email: str, password: str) -> dict[str, str]:
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_production_hardening_guards() -> None:
    bad_prod = Settings(
        app_env="production",
        debug=True,
        cookie_secure=False,
        jwt_secret_key="dev-only-super-secret-key-change-in-production-min-32-chars",
    )
    with pytest.raises(RuntimeError):
        bad_prod.assert_production_hardening()

    good_prod = Settings(
        app_env="production",
        debug=False,
        cookie_secure=True,
        jwt_secret_key="a" * 64,
    )
    good_prod.assert_production_hardening()


@pytest.mark.asyncio
async def test_adjustments_audit_exports_and_master_metrics(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    await seed_master_admin(db_session)
    master_h = await _login_headers(client, settings.seed_master_email, settings.seed_master_password)

    # Cria 2 organizacoes
    org_a = (
        await client.post(
            "/api/v1/admin/organizations",
            headers=master_h,
            json={"name": "Comercio Alfa", "cnpj_or_doc": "61.000.000/0001-61"},
        )
    ).json()["id"]
    org_b = (
        await client.post(
            "/api/v1/admin/organizations",
            headers=master_h,
            json={"name": "Comercio Beta", "cnpj_or_doc": "62.000.000/0001-62"},
        )
    ).json()["id"]

    await client.post(
        f"/api/v1/admin/organizations/{org_a}/admins",
        headers=master_h,
        json={"full_name": "Adm Alfa", "email": "adm@alfa6.com.br", "password": "Password123!"},
    )
    await client.post(
        f"/api/v1/admin/organizations/{org_b}/admins",
        headers=master_h,
        json={"full_name": "Adm Beta", "email": "adm@beta6.com.br", "password": "Password123!"},
    )
    adm_a_h = await _login_headers(client, "adm@alfa6.com.br", "Password123!")
    adm_b_h = await _login_headers(client, "adm@beta6.com.br", "Password123!")

    emp_id = (
        await client.post(
            "/api/v1/users",
            headers=adm_a_h,
            json={
                "full_name": "Fernanda Costa",
                "email": "fernanda@alfa6.com.br",
                "employee_code": "F601",
                "password": "Password123!",
                "pin": "321654",
            },
        )
    ).json()["id"]
    emp_h = await _login_headers(client, "fernanda@alfa6.com.br", "Password123!")

    # Jornada Seg-Sex 08:00-12:00 / 13:00-17:00, R$ 2.200/mes (R$ 10/h)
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
            "base_salary_or_rate": "2200.00",
            "monthly_hours_divisor": 220,
            "overtime_multiplier_weekday": "1.50",
            "overtime_multiplier_holiday": "2.00",
            "time_bank_enabled": False,
            "days": days,
        },
    )

    user = (await db_session.execute(select(User).where(User.id == emp_id))).scalar_one()

    # Registra 3 batidas em 2026-08-10 (esqueceu a SAIDA!): 08:00, 12:00, 13:00 BRT
    entries = []
    for ts in [
        datetime(2026, 8, 10, 11, 0, tzinfo=timezone.utc),
        datetime(2026, 8, 10, 15, 0, tzinfo=timezone.utc),
        datetime(2026, 8, 10, 16, 0, tzinfo=timezone.utc),
    ]:
        e, _, _ = await register_time_entry(
            db_session,
            organization_id=user.organization_id,
            target_user=user,
            actor_user_id=user.id,
            auth_method=AuthMethod.PIN,
            latitude=Decimal("-23.5505200"),
            longitude=Decimal("-46.6333080"),
            recorded_at_utc_override=ts,
            pin_for_verification="321654",
        )
        entries.append(e)

    # Dia esta INCOMPLETE inicialmente
    my_sum_before = (
        await client.get(
            "/api/v1/reports/my-summary?start_date=2026-08-01&end_date=2026-08-31",
            headers=emp_h,
        )
    ).json()
    assert my_sum_before["days"][0]["status"] == "INCOMPLETE"

    # FUNCIONARIO nao pode criar ajuste (403)
    assert (
        await client.post(
            "/api/v1/adjustments",
            headers=emp_h,
            json={
                "user_id": emp_id,
                "work_date": "2026-08-10",
                "entry_type": "SAIDA",
                "action": "ADD_MISSING",
                "adjusted_time_local": "18:00:00",
                "reason": "Tentativa indevida de autoajuste",
            },
        )
    ).status_code == 403

    # ADM Beta (outra org) nao pode ajustar Fernanda (404)
    assert (
        await client.post(
            "/api/v1/adjustments",
            headers=adm_b_h,
            json={
                "user_id": emp_id,
                "work_date": "2026-08-10",
                "entry_type": "SAIDA",
                "action": "ADD_MISSING",
                "adjusted_time_local": "18:00:00",
                "reason": "Tentativa cross-tenant",
            },
        )
    ).status_code == 404

    # ADM Alfa aplica ADD_MISSING para SAIDA as 18:00 BRT -> 1h extra = R$ 15,00
    adj_resp = await client.post(
        "/api/v1/adjustments",
        headers=adm_a_h,
        json={
            "user_id": emp_id,
            "work_date": "2026-08-10",
            "entry_type": "SAIDA",
            "action": "ADD_MISSING",
            "adjusted_time_local": "18:00:00",
            "reason": "Colaboradora esqueceu de bater saida apos reuniao externa",
        },
    )
    assert adj_resp.status_code == 201, adj_resp.text

    # Verifica recalculo automatico + time_entries originais intocados (continuam 3 registros + cadeia valida!)
    my_sum_after = (
        await client.get(
            "/api/v1/reports/my-summary?start_date=2026-08-01&end_date=2026-08-31",
            headers=emp_h,
        )
    ).json()
    assert my_sum_after["days"][0]["status"] == "COMPLETE"
    assert my_sum_after["total_worked_minutes"] == 540
    assert my_sum_after["total_overtime_50_minutes"] == 60
    assert my_sum_after["total_estimated_pay_amount"] == "15.00"

    raw_count = len((await db_session.execute(select(TimeEntry))).scalars().all())
    assert raw_count == 3  # nunca altera nem insere ajuste em time_entries!

    integrity = (await client.get("/api/v1/punches/integrity", headers=adm_a_h)).json()
    assert integrity["is_valid"] is True
    assert integrity["total_entries"] == 3

    # OVERRIDE_TIME na ENTRADA original (de 08:00 para 09:00 BRT) -> 0h extra (8h trabalhadas)
    override_resp = await client.post(
        "/api/v1/adjustments",
        headers=adm_a_h,
        json={
            "user_id": emp_id,
            "work_date": "2026-08-10",
            "entry_type": "ENTRADA",
            "action": "OVERRIDE_TIME",
            "original_entry_id": str(entries[0].id),
            "adjusted_time_local": "09:00:00",
            "reason": "Correcao de horario de entrada apos atestado parcial",
        },
    )
    assert override_resp.status_code == 201, override_resp.text
    my_sum_override = (
        await client.get(
            "/api/v1/reports/my-summary?start_date=2026-08-01&end_date=2026-08-31",
            headers=emp_h,
        )
    ).json()
    assert my_sum_override["total_worked_minutes"] == 480
    assert my_sum_override["total_estimated_pay_amount"] == "0.00"

    # Exportacao CSV & PDF (Geral e Individual)
    csv_resp = await client.get(
        "/api/v1/exports/timesheet.csv?start_date=2026-08-01&end_date=2026-08-31",
        headers=adm_a_h,
    )
    assert csv_resp.status_code == 200
    assert "text/csv" in csv_resp.headers["content-type"]
    assert "relatorio-ponto-geral-" in csv_resp.headers["content-disposition"]
    csv_text = csv_resp.content.decode("utf-8-sig")
    assert "Fernanda Costa" in csv_text
    assert "Valor-Hora (R$)" in csv_text
    assert "RESUMO CONSOLIDADO" in csv_text
    assert ";SIM;" in csv_text  # coluna Ajustado

    pdf_geral_resp = await client.get(
        "/api/v1/exports/timesheet.pdf?start_date=2026-08-01&end_date=2026-08-31",
        headers=adm_a_h,
    )
    assert pdf_geral_resp.status_code == 200
    assert pdf_geral_resp.headers["content-type"] == "application/pdf"
    assert "relatorio-ponto-geral-" in pdf_geral_resp.headers["content-disposition"]
    assert pdf_geral_resp.content.startswith(b"%PDF-")

    pdf_ind_resp = await client.get(
        f"/api/v1/exports/timesheet.pdf?start_date=2026-08-01&end_date=2026-08-31&user_id={emp_id}",
        headers=adm_a_h,
    )
    assert pdf_ind_resp.status_code == 200
    assert "f601-fernanda-costa" in pdf_ind_resp.headers["content-disposition"]
    assert pdf_ind_resp.content.startswith(b"%PDF-")

    pdf_resp = await client.get(
        "/api/v1/exports/timesheet.pdf?start_date=2026-08-01&end_date=2026-08-31",
        headers=emp_h,
    )
    assert pdf_resp.status_code == 200
    assert pdf_resp.headers["content-type"] == "application/pdf"
    assert pdf_resp.content.startswith(b"%PDF-")

    # Audit logs: ADM Alfa ve apenas logs da Alfa; ADM Beta nao ve ajustes da Alfa
    logs_a = (await client.get("/api/v1/audit-logs?action=TIME_ENTRY_ADJUSTED", headers=adm_a_h)).json()
    assert len(logs_a) == 2
    logs_b = (await client.get("/api/v1/audit-logs?action=TIME_ENTRY_ADJUSTED", headers=adm_b_h)).json()
    assert len(logs_b) == 0

    # Metricas globais exclusivas do ADM_MASTER
    assert (await client.get("/api/v1/admin/metrics", headers=adm_a_h)).status_code == 403
    metrics = (await client.get("/api/v1/admin/metrics", headers=master_h)).json()
    assert metrics["database_status"] == "ok"
    assert metrics["total_organizations"] == 2
    assert metrics["total_time_entries"] == 3
    assert metrics["total_adjustments"] == 2

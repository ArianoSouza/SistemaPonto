from datetime import datetime, timezone
from decimal import Decimal

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.audit import AuditLog
from app.models.enums import AuthMethod, PunchType
from app.models.user import User
from app.services.punch_service import (
    GENESIS_HASH,
    haversine_distance_meters,
    register_time_entry,
)
from app.services.seed_service import seed_master_admin


async def _login_headers(client: AsyncClient, email: str, password: str) -> dict[str, str]:
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


async def _bootstrap_org_and_employee(
    client: AsyncClient,
    db_session: AsyncSession,
    *,
    cnpj: str = "44.444.444/0001-44",
    adm_email: str = "adm@ponto3.com.br",
    emp_email: str = "emp@ponto3.com.br",
    emp_code: str = "E001",
    emp_pin: str = "135790",
    geofence: dict | None = None,
) -> tuple[str, dict[str, str], str, dict[str, str]]:
    await seed_master_admin(db_session)
    master_h = await _login_headers(client, settings.seed_master_email, settings.seed_master_password)

    org_payload: dict = {"name": f"Empresa {cnpj}", "cnpj_or_doc": cnpj, "allow_pin_fallback": True}
    if geofence:
        org_payload.update(geofence)

    org_id = (
        await client.post("/api/v1/admin/organizations", headers=master_h, json=org_payload)
    ).json()["id"]

    await client.post(
        f"/api/v1/admin/organizations/{org_id}/admins",
        headers=master_h,
        json={"full_name": "Admin", "email": adm_email, "password": "AdminPassword123!"},
    )
    adm_h = await _login_headers(client, adm_email, "AdminPassword123!")

    emp_id = (
        await client.post(
            "/api/v1/users",
            headers=adm_h,
            json={
                "full_name": "Colaborador Ponto",
                "email": emp_email,
                "employee_code": emp_code,
                "password": "EmpPassword123!",
                "pin": emp_pin,
                "role": "FUNCIONARIO",
            },
        )
    ).json()["id"]
    emp_h = await _login_headers(client, emp_email, "EmpPassword123!")
    return org_id, adm_h, emp_id, emp_h


def test_haversine_distance_accuracy() -> None:
    same = haversine_distance_meters(
        Decimal("-23.5505200"),
        Decimal("-46.6333080"),
        Decimal("-23.5505200"),
        Decimal("-46.6333080"),
    )
    assert same == Decimal("0.00")

    # ~111.19 metros por 0.001 grau de latitude
    dist = haversine_distance_meters(
        Decimal("-23.5505200"),
        Decimal("-46.6333080"),
        Decimal("-23.5515200"),
        Decimal("-46.6333080"),
    )
    assert Decimal("108.00") <= dist <= Decimal("115.00")


@pytest.mark.asyncio
async def test_pin_punch_cooldown_clock_skew_and_kiosk_mode(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, adm_h, emp_id, emp_h = await _bootstrap_org_and_employee(client, db_session)

    # Proxima marcacao esperada inicialmente deve ser ENTRADA
    next_resp = await client.get("/api/v1/punches/today/next", headers=emp_h)
    assert next_resp.status_code == 200
    assert next_resp.json()["next_expected_entry"] == "ENTRADA"
    assert next_resp.json()["timezone"] == "America/Sao_Paulo"

    # Batida individual com clock skew falso no cliente (2020-01-01) -> servidor ignora horario do cliente
    punch1 = await client.post(
        "/api/v1/punches/pin",
        headers=emp_h,
        json={
            "pin": "135790",
            "latitude": "-23.5505200",
            "longitude": "-46.6333080",
            "geo_accuracy_meters": "12.50",
            "client_reported_at": "2020-01-01T10:00:00Z",
        },
    )
    assert punch1.status_code == 201, punch1.text
    p1 = punch1.json()
    assert p1["nsr"] == 1
    assert p1["entry_type"] == "ENTRADA"
    assert p1["auth_method"] == "PIN"
    assert p1["previous_hash"] == GENESIS_HASH
    assert len(p1["record_hash"]) == 64
    assert not p1["recorded_at_utc"].startswith("2020-")

    # Confirma alerta de divergencia de relogio em audit_logs
    skew_logs = (
        await db_session.execute(
            select(AuditLog).where(AuditLog.action == "PUNCH_CLOCK_SKEW_DETECTED")
        )
    ).scalars().all()
    assert len(skew_logs) == 1

    # Batida imediata em seguida deve ser bloqueada pelo cooldown de 2 minutos (409)
    dup_resp = await client.post(
        "/api/v1/punches/pin",
        headers=emp_h,
        json={
            "pin": "135790",
            "latitude": "-23.5505200",
            "longitude": "-46.6333080",
        },
    )
    assert dup_resp.status_code == 409

    # FUNCIONARIO e ADM nao podem usar modo Totem via employee_code
    for hdrs in (emp_h, adm_h):
        forbidden_kiosk = await client.post(
            "/api/v1/punches/pin",
            headers=hdrs,
            json={
                "pin": "135790",
                "employee_code": "E001",
                "latitude": "-23.5505200",
                "longitude": "-46.6333080",
            },
        )
        assert forbidden_kiosk.status_code == 403

    # ADM cria um usuario dedicado TOTEM para a recepcao
    totem_create = await client.post(
        "/api/v1/users",
        headers=adm_h,
        json={
            "full_name": "Totem Recepcao",
            "email": "totem@ponto3.com.br",
            "password": "TotemPassword123!",
            "role": "TOTEM",
        },
    )
    assert totem_create.status_code == 201, totem_create.text
    totem_h = await _login_headers(client, "totem@ponto3.com.br", "TotemPassword123!")

    # TOTEM identifica colaborador APENAS pelo PIN e ve nome + matricula para confirmacao
    ident_resp = await client.post(
        "/api/v1/punches/totem/identify",
        headers=totem_h,
        json={"pin": "135790"},
    )
    assert ident_resp.status_code == 200, ident_resp.text
    ident = ident_resp.json()
    assert ident["user_id"] == emp_id
    assert ident["full_name"] == "Colaborador Ponto"
    assert ident["employee_code"] == "E001"
    assert ident["next_expected_entry"] == "SAIDA_INTERVALO"

    # PIN duplicado dentro da mesma organizacao deve retornar 409 Conflict
    dup_pin_user = await client.post(
        "/api/v1/users",
        headers=adm_h,
        json={
            "full_name": "Outro Colaborador",
            "email": "outro@ponto3.com.br",
            "employee_code": "E009",
            "password": "EmpPassword123!",
            "pin": "135790",
            "role": "FUNCIONARIO",
        },
    )
    assert dup_pin_user.status_code == 409

    # Cria segundo colaborador com PIN proprio e bate ponto no TOTEM usando APENAS PIN + confirmacao
    emp2_id = (
        await client.post(
            "/api/v1/users",
            headers=adm_h,
            json={
                "full_name": "Maria Totem",
                "email": "mariatotem@ponto3.com.br",
                "employee_code": "E002",
                "password": "EmpPassword123!",
                "pin": "246810",
                "role": "FUNCIONARIO",
            },
        )
    ).json()["id"]
    ident_m = (
        await client.post("/api/v1/punches/totem/identify", headers=totem_h, json={"pin": "246810"})
    ).json()
    assert ident_m["full_name"] == "Maria Totem"
    assert ident_m["employee_code"] == "E002"

    totem_pin_only = await client.post(
        "/api/v1/punches/pin",
        headers=totem_h,
        json={
            "pin": "246810",
            "expected_user_id": emp2_id,
            "latitude": "-23.5505200",
            "longitude": "-46.6333080",
        },
    )
    assert totem_pin_only.status_code == 201, totem_pin_only.text
    assert totem_pin_only.json()["user_id"] == emp2_id
    assert totem_pin_only.json()["entry_type"] == "ENTRADA"

    # TOTEM NAO tem acesso a rotas administrativas ou pessoais (principio do menor privilegio)
    assert (await client.get("/api/v1/dashboard/summary", headers=totem_h)).status_code == 403
    assert (await client.get("/api/v1/users", headers=totem_h)).status_code == 403
    assert (await client.get("/api/v1/punches", headers=totem_h)).status_code == 403
    assert (await client.get("/api/v1/punches/me", headers=totem_h)).status_code == 403
    # ADM e FUNCIONARIO nao podem chamar /totem/identify
    assert (
        await client.post("/api/v1/punches/totem/identify", headers=emp_h, json={"pin": "135790"})
    ).status_code == 403

    # TOTEM nao aparece como colaborador no Dashboard da organizacao
    dash = (await client.get("/api/v1/dashboard/summary", headers=adm_h)).json()
    assert all(r["email"] != "totem@ponto3.com.br" for r in dash["employees"])

    # Historico /me e /punches (emp1 tem 1 batida; org tem 2 batidas contando Maria Totem)
    my_punches = (await client.get("/api/v1/punches/me", headers=emp_h)).json()
    assert len(my_punches) == 1
    assert my_punches[0]["nsr"] == 1

    org_punches = (await client.get("/api/v1/punches", headers=adm_h)).json()
    assert len(org_punches) == 2

    # Integridade da cadeia SHA-256
    integrity = (await client.get("/api/v1/punches/integrity", headers=adm_h)).json()
    assert integrity["is_valid"] is True
    assert integrity["total_entries"] == 2


@pytest.mark.asyncio
async def test_geofence_alert_and_enforce_modes(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    # 1) Modo alerta (geofence_enforce=False): permite batida fora do raio mas marca False + audita
    _, adm_h, _, emp_h = await _bootstrap_org_and_employee(
        client,
        db_session,
        cnpj="55.555.555/0001-55",
        adm_email="adm@geo.com.br",
        emp_email="emp@geo.com.br",
        geofence={
            "geofence_lat": "-23.5505200",
            "geofence_lng": "-46.6333080",
            "geofence_radius_meters": 100,
            "geofence_enforce": False,
        },
    )

    far_punch = await client.post(
        "/api/v1/punches/pin",
        headers=emp_h,
        json={
            "pin": "135790",
            "latitude": "-23.5605200",  # ~1.1 km de distancia
            "longitude": "-46.6333080",
        },
    )
    assert far_punch.status_code == 201, far_punch.text
    assert far_punch.json()["is_within_geofence"] is False
    assert Decimal(far_punch.json()["distance_meters"]) > Decimal("1000")

    alert_logs = (
        await db_session.execute(select(AuditLog).where(AuditLog.action == "PUNCH_GEOFENCE_ALERT"))
    ).scalars().all()
    assert len(alert_logs) == 1

    # 2) Ativa bloqueio rigoroso (geofence_enforce=True) para novo funcionario na mesma org
    emp2_resp = await client.post(
        "/api/v1/users",
        headers=adm_h,
        json={
            "full_name": "Colaborador 2",
            "email": "emp2@geo.com.br",
            "employee_code": "E002",
            "password": "EmpPassword123!",
            "pin": "246810",
        },
    )
    assert emp2_resp.status_code == 201
    emp2_h = await _login_headers(client, "emp2@geo.com.br", "EmpPassword123!")

    await client.patch(
        "/api/v1/organizations/current",
        headers=adm_h,
        json={"geofence_enforce": True},
    )

    # Fora do raio agora retorna 403
    blocked = await client.post(
        "/api/v1/punches/pin",
        headers=emp2_h,
        json={
            "pin": "246810",
            "latitude": "-23.5605200",
            "longitude": "-46.6333080",
        },
    )
    assert blocked.status_code == 403

    # Dentro do raio (~11m) passa com is_within_geofence=True
    allowed = await client.post(
        "/api/v1/punches/pin",
        headers=emp2_h,
        json={
            "pin": "246810",
            "latitude": "-23.5506000",
            "longitude": "-46.6333080",
        },
    )
    assert allowed.status_code == 201, allowed.text
    assert allowed.json()["is_within_geofence"] is True


@pytest.mark.asyncio
async def test_pin_lockout_after_5_failed_attempts(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, _, emp_h = await _bootstrap_org_and_employee(
        client,
        db_session,
        cnpj="66.666.666/0001-66",
        adm_email="adm@lock.com.br",
        emp_email="emp@lock.com.br",
        emp_pin="777888",
    )

    # 4 tentativas erradas -> 401
    for _ in range(4):
        resp = await client.post(
            "/api/v1/punches/pin",
            headers=emp_h,
            json={"pin": "000000", "latitude": "-23.5505200", "longitude": "-46.6333080"},
        )
        assert resp.status_code == 401

    # 5a tentativa errada -> dispara bloqueio (429)
    fifth = await client.post(
        "/api/v1/punches/pin",
        headers=emp_h,
        json={"pin": "000000", "latitude": "-23.5505200", "longitude": "-46.6333080"},
    )
    assert fifth.status_code == 429

    # Mesmo com o PIN correto durante a janela de bloqueio -> continua 429
    valid_during_lock = await client.post(
        "/api/v1/punches/pin",
        headers=emp_h,
        json={"pin": "777888", "latitude": "-23.5505200", "longitude": "-46.6333080"},
    )
    assert valid_during_lock.status_code == 429

    lock_logs = (
        await db_session.execute(select(AuditLog).where(AuditLog.action == "PIN_LOCKOUT_TRIGGERED"))
    ).scalars().all()
    assert len(lock_logs) == 1


@pytest.mark.asyncio
async def test_full_4_punch_chain_night_shift_and_tenant_isolation(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    org_a_id, adm_a_h, emp_a_id, _ = await _bootstrap_org_and_employee(
        client,
        db_session,
        cnpj="77.777.777/0001-77",
        adm_email="adm@turno.com.br",
        emp_email="emp@turno.com.br",
        emp_code="N001",
        emp_pin="111222",
    )
    _, adm_b_h, _, _ = await _bootstrap_org_and_employee(
        client,
        db_session,
        cnpj="88.888.888/0001-88",
        adm_email="adm@outra.com.br",
        emp_email="emp@outra.com.br",
        emp_code="O001",
        emp_pin="333444",
    )

    user_a = (await db_session.execute(select(User).where(User.id == emp_a_id))).scalar_one()

    # Simula turno noturno em America/Sao_Paulo (-03:00):
    # 2026-08-10 22:00 BRT = 2026-08-11 01:00 UTC -> work_date = 2026-08-10
    # 2026-08-11 02:00 BRT = 2026-08-11 05:00 UTC -> ainda pertence a work_date = 2026-08-10!
    # 2026-08-11 03:00 BRT = 2026-08-11 06:00 UTC -> work_date = 2026-08-10
    # 2026-08-11 06:00 BRT = 2026-08-11 09:00 UTC -> work_date = 2026-08-10
    timestamps = [
        datetime(2026, 8, 11, 1, 0, 0, tzinfo=timezone.utc),
        datetime(2026, 8, 11, 5, 0, 0, tzinfo=timezone.utc),
        datetime(2026, 8, 11, 6, 0, 0, tzinfo=timezone.utc),
        datetime(2026, 8, 11, 9, 0, 0, tzinfo=timezone.utc),
    ]
    recorded = []
    for ts in timestamps:
        entry, _, _ = await register_time_entry(
            db_session,
            organization_id=user_a.organization_id,
            target_user=user_a,
            actor_user_id=user_a.id,
            auth_method=AuthMethod.PIN,
            latitude=Decimal("-23.5505200"),
            longitude=Decimal("-46.6333080"),
            recorded_at_utc_override=ts,
            pin_for_verification="111222",
        )
        recorded.append(entry)

    assert [e.nsr for e in recorded] == [1, 2, 3, 4]
    assert [e.entry_type for e in recorded] == [
        PunchType.ENTRADA,
        PunchType.SAIDA_INTERVALO,
        PunchType.RETORNO_INTERVALO,
        PunchType.SAIDA,
    ]
    assert all(e.work_date.isoformat() == "2026-08-10" for e in recorded)
    assert recorded[0].previous_hash == GENESIS_HASH
    assert recorded[1].previous_hash == recorded[0].record_hash
    assert recorded[2].previous_hash == recorded[1].record_hash
    assert recorded[3].previous_hash == recorded[2].record_hash

    # Verifica integridade via endpoint da Org A
    integrity_a = (await client.get("/api/v1/punches/integrity", headers=adm_a_h)).json()
    assert integrity_a["is_valid"] is True
    assert integrity_a["total_entries"] == 4

    # Isolamento multi-tenant: ADM Org B nao enxerga batidas da Org A, e TOTEM Org B nao pode bater por Org A
    assert (await client.get("/api/v1/punches", headers=adm_b_h)).json() == []
    totem_b_resp = await client.post(
        "/api/v1/users",
        headers=adm_b_h,
        json={
            "full_name": "Totem Org B",
            "email": "totemb@outra.com.br",
            "password": "TotemPassword123!",
            "role": "TOTEM",
        },
    )
    assert totem_b_resp.status_code == 201
    totem_b_h = await _login_headers(client, "totemb@outra.com.br", "TotemPassword123!")
    cross_kiosk = await client.post(
        "/api/v1/punches/pin",
        headers=totem_b_h,
        json={
            "pin": "111222",
            "employee_code": "N001",
            "latitude": "-23.5505200",
            "longitude": "-46.6333080",
        },
    )
    assert cross_kiosk.status_code == 404


@pytest.mark.asyncio
async def test_short_breakless_shift_uses_2_punch_sequence(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """Jornada curta sem intervalo (ex.: 4h corridas) espera apenas ENTRADA -> SAIDA."""
    _, adm_h, emp_id, emp_h = await _bootstrap_org_and_employee(
        client,
        db_session,
        cnpj="89.888.888/0001-89",
        adm_email="adm@curta.com.br",
        emp_email="emp@curta.com.br",
        emp_code="C401",
        emp_pin="654987",
    )

    # Configura jornada de 4h sem intervalo todos os dias da semana
    short_days = [
        {
            "day_of_week": dow,
            "is_workday": True,
            "expected_entry": "08:00:00",
            "expected_exit": "12:00:00",
        }
        for dow in range(7)
    ]
    sched_resp = await client.post(
        f"/api/v1/users/{emp_id}/schedules",
        headers=adm_h,
        json={
            "effective_from": "2025-01-01",
            "salary_type": "HOURLY",
            "base_salary_or_rate": "20.00",
            "days": short_days,
        },
    )
    assert sched_resp.status_code == 201, sched_resp.text

    user = (await db_session.execute(select(User).where(User.id == emp_id))).scalar_one()

    # Registra ENTRADA as 08:00 BRT e SAIDA as 12:00 BRT (sem intervalo)
    e1, _, _ = await register_time_entry(
        db_session,
        organization_id=user.organization_id,
        target_user=user,
        actor_user_id=user.id,
        auth_method=AuthMethod.PIN,
        latitude=Decimal("-23.5505200"),
        longitude=Decimal("-46.6333080"),
        recorded_at_utc_override=datetime(2026, 8, 10, 11, 0, tzinfo=timezone.utc),
        pin_for_verification="654987",
    )
    assert e1.entry_type == PunchType.ENTRADA

    e2, _, _ = await register_time_entry(
        db_session,
        organization_id=user.organization_id,
        target_user=user,
        actor_user_id=user.id,
        auth_method=AuthMethod.PIN,
        latitude=Decimal("-23.5505200"),
        longitude=Decimal("-46.6333080"),
        recorded_at_utc_override=datetime(2026, 8, 10, 15, 0, tzinfo=timezone.utc),
        pin_for_verification="654987",
    )
    assert e2.entry_type == PunchType.SAIDA

    # Resumo pessoal confirma 240 min trabalhados, COMPLETE e saldo 0
    summary = (
        await client.get(
            "/api/v1/reports/my-summary?start_date=2026-08-01&end_date=2026-08-31",
            headers=emp_h,
        )
    ).json()
    assert summary["total_worked_minutes"] == 240
    assert summary["accumulated_balance_minutes"] == 0
    assert summary["days"][0]["status"] == "COMPLETE"

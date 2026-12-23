import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import verify_secret
from app.models.user import User
from app.services.seed_service import seed_master_admin


async def _login_headers(client: AsyncClient, email: str, password: str) -> dict[str, str]:
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _standard_week_days() -> list[dict]:
    days = []
    for dow in range(7):
        if dow in (0, 6):
            days.append({"day_of_week": dow, "is_workday": False})
        else:
            days.append(
                {
                    "day_of_week": dow,
                    "is_workday": True,
                    "expected_entry": "08:00:00",
                    "expected_break_start": "12:00:00",
                    "expected_break_end": "13:00:00",
                    "expected_exit": "17:00:00",
                }
            )
    return days


@pytest.mark.asyncio
async def test_master_organization_crud_and_org_admin_creation(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    await seed_master_admin(db_session)
    master_h = await _login_headers(client, settings.seed_master_email, settings.seed_master_password)

    # Criar organizacao
    create_resp = await client.post(
        "/api/v1/admin/organizations",
        headers=master_h,
        json={
            "name": "Clinica Modelo LTDA",
            "cnpj_or_doc": "12.345.678/0001-90",
            "timezone": "America/Sao_Paulo",
            "allow_pin_fallback": True,
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    org_id = create_resp.json()["id"]

    # Duplicidade de CNPJ -> 409
    dup_resp = await client.post(
        "/api/v1/admin/organizations",
        headers=master_h,
        json={"name": "Outra", "cnpj_or_doc": "12.345.678/0001-90"},
    )
    assert dup_resp.status_code == 409

    # ADM_MASTER cria ADM da organizacao
    adm_resp = await client.post(
        f"/api/v1/admin/organizations/{org_id}/admins",
        headers=master_h,
        json={
            "full_name": "Gestora Ana",
            "email": "ana@clinica.com.br",
            "employee_code": "ADM01",
            "password": "StrongPassword123!",
            "pin": "123456",
        },
    )
    assert adm_resp.status_code == 201, adm_resp.text
    assert adm_resp.json()["role"] == "ADM"
    assert adm_resp.json()["has_pin"] is True
    assert "pin_hash" not in adm_resp.json()

    # ADM consegue logar e configurar geofence da propria organizacao
    adm_h = await _login_headers(client, "ana@clinica.com.br", "StrongPassword123!")

    # Geofence incompleto deve falhar com 422
    bad_geo = await client.patch(
        "/api/v1/organizations/current",
        headers=adm_h,
        json={"geofence_lat": "-23.5505200"},
    )
    assert bad_geo.status_code == 422

    # Geofence completo funciona
    ok_geo = await client.patch(
        "/api/v1/organizations/current",
        headers=adm_h,
        json={
            "geofence_lat": "-23.5505200",
            "geofence_lng": "-46.6333080",
            "geofence_radius_meters": 150,
            "geofence_enforce": True,
        },
    )
    assert ok_geo.status_code == 200, ok_geo.text
    assert ok_geo.json()["geofence_enforce"] is True
    assert ok_geo.json()["geofence_radius_meters"] == 150

    # ADM_MASTER suspende e reativa a organizacao
    suspend = await client.patch(
        f"/api/v1/admin/organizations/{org_id}",
        headers=master_h,
        json={"is_active": False},
    )
    assert suspend.status_code == 200
    assert (await client.get("/api/v1/organizations/current", headers=adm_h)).status_code == 403

    reactivate = await client.patch(
        f"/api/v1/admin/organizations/{org_id}",
        headers=master_h,
        json={"is_active": True},
    )
    assert reactivate.status_code == 200
    assert (await client.get("/api/v1/organizations/current", headers=adm_h)).status_code == 200


@pytest.mark.asyncio
async def test_users_crud_pin_argon2id_and_tenant_isolation(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    await seed_master_admin(db_session)
    master_h = await _login_headers(client, settings.seed_master_email, settings.seed_master_password)

    # Cria 2 organizacoes e 1 ADM em cada
    org_a = (
        await client.post(
            "/api/v1/admin/organizations",
            headers=master_h,
            json={"name": "Org A", "cnpj_or_doc": "11.000.000/0001-11"},
        )
    ).json()["id"]
    org_b = (
        await client.post(
            "/api/v1/admin/organizations",
            headers=master_h,
            json={"name": "Org B", "cnpj_or_doc": "22.000.000/0001-22"},
        )
    ).json()["id"]

    await client.post(
        f"/api/v1/admin/organizations/{org_a}/admins",
        headers=master_h,
        json={"full_name": "Adm A", "email": "adma@orga.com.br", "password": "PasswordA123!"},
    )
    await client.post(
        f"/api/v1/admin/organizations/{org_b}/admins",
        headers=master_h,
        json={"full_name": "Adm B", "email": "admb@orgb.com.br", "password": "PasswordB123!"},
    )

    adm_a_h = await _login_headers(client, "adma@orga.com.br", "PasswordA123!")
    adm_b_h = await _login_headers(client, "admb@orgb.com.br", "PasswordB123!")

    # PIN invalido (nao 6 digitos) -> 422
    bad_pin = await client.post(
        "/api/v1/users",
        headers=adm_a_h,
        json={
            "full_name": "Joao Silva",
            "email": "joao@orga.com.br",
            "employee_code": "F001",
            "password": "PasswordJ123!",
            "pin": "12ab",
            "role": "FUNCIONARIO",
        },
    )
    assert bad_pin.status_code == 422

    # Criar funcionario com PIN valido
    emp_resp = await client.post(
        "/api/v1/users",
        headers=adm_a_h,
        json={
            "full_name": "Joao Silva",
            "email": "joao@orga.com.br",
            "employee_code": "F001",
            "password": "PasswordJ123!",
            "pin": "654321",
            "role": "FUNCIONARIO",
        },
    )
    assert emp_resp.status_code == 201, emp_resp.text
    emp_id = emp_resp.json()["id"]
    assert emp_resp.json()["has_pin"] is True

    # Verifica Argon2id real no banco (nunca texto puro)
    db_user = (await db_session.execute(select(User).where(User.id == emp_id))).scalar_one()
    assert db_user.pin_hash is not None
    assert db_user.pin_hash.startswith("$argon2id$")
    assert verify_secret("654321", db_user.pin_hash) is True
    assert verify_secret("000000", db_user.pin_hash) is False

    # Atualizar PIN e nome
    upd_resp = await client.patch(
        f"/api/v1/users/{emp_id}",
        headers=adm_a_h,
        json={"full_name": "Joao Carlos Silva", "pin": "998877"},
    )
    assert upd_resp.status_code == 200
    assert upd_resp.json()["full_name"] == "Joao Carlos Silva"
    await db_session.refresh(db_user)
    assert verify_secret("998877", db_user.pin_hash) is True
    assert verify_secret("654321", db_user.pin_hash) is False

    # Consentimento LGPD pelo proprio funcionario
    emp_h = await _login_headers(client, "joao@orga.com.br", "PasswordJ123!")
    consent_resp = await client.post(f"/api/v1/users/{emp_id}/biometric-consent", headers=emp_h)
    assert consent_resp.status_code == 200
    assert consent_resp.json()["biometric_consent_at"] is not None

    # Isolamento cross-tenant: ADM B nao consegue ver nem editar Joao da Org A
    assert (await client.get(f"/api/v1/users/{emp_id}", headers=adm_b_h)).status_code == 404
    assert (
        await client.patch(f"/api/v1/users/{emp_id}", headers=adm_b_h, json={"full_name": "Hack"})
    ).status_code == 404

    # FUNCIONARIO nao pode listar nem criar usuarios
    assert (await client.get("/api/v1/users", headers=emp_h)).status_code == 403


@pytest.mark.asyncio
async def test_work_schedule_versioning_night_shift_and_overlap_protection(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    await seed_master_admin(db_session)
    master_h = await _login_headers(client, settings.seed_master_email, settings.seed_master_password)

    org_id = (
        await client.post(
            "/api/v1/admin/organizations",
            headers=master_h,
            json={"name": "Fabrica Sul", "cnpj_or_doc": "33.000.000/0001-33"},
        )
    ).json()["id"]
    await client.post(
        f"/api/v1/admin/organizations/{org_id}/admins",
        headers=master_h,
        json={"full_name": "Adm Fabrica", "email": "adm@fabrica.com.br", "password": "PasswordF123!"},
    )
    adm_h = await _login_headers(client, "adm@fabrica.com.br", "PasswordF123!")

    emp1 = (
        await client.post(
            "/api/v1/users",
            headers=adm_h,
            json={
                "full_name": "Maria Souza",
                "email": "maria@fabrica.com.br",
                "employee_code": "M001",
                "password": "PasswordM123!",
                "pin": "112233",
            },
        )
    ).json()["id"]
    emp2 = (
        await client.post(
            "/api/v1/users",
            headers=adm_h,
            json={
                "full_name": "Pedro Lima",
                "email": "pedro@fabrica.com.br",
                "employee_code": "P001",
                "password": "PasswordP123!",
                "pin": "445566",
            },
        )
    ).json()["id"]

    # Criar jornada v1 (vigente desde 2026-01-01 em aberto)
    s1_resp = await client.post(
        f"/api/v1/users/{emp1}/schedules",
        headers=adm_h,
        json={
            "effective_from": "2026-01-01",
            "salary_type": "MONTHLY",
            "base_salary_or_rate": "3300.00",
            "monthly_hours_divisor": 220,
            "overtime_multiplier_weekday": "1.50",
            "overtime_multiplier_holiday": "2.00",
            "time_bank_enabled": True,
            "days": _standard_week_days(),
        },
    )
    assert s1_resp.status_code == 201, s1_resp.text
    s1 = s1_resp.json()
    assert s1["base_salary_or_rate"] == "3300.00"
    monday = next(d for d in s1["days"] if d["day_of_week"] == 1)
    assert monday["expected_work_minutes"] == 480  # 8h liquidas

    # Criar jornada v2 a partir de 2026-06-01 (turno noturno: 22:00-02:00 / 03:00-06:00 = 420 min)
    night_days = [
        {"day_of_week": 0, "is_workday": False},
        {"day_of_week": 6, "is_workday": False},
    ] + [
        {
            "day_of_week": dow,
            "is_workday": True,
            "expected_entry": "22:00:00",
            "expected_break_start": "02:00:00",
            "expected_break_end": "03:00:00",
            "expected_exit": "06:00:00",
        }
        for dow in range(1, 6)
    ]
    s2_resp = await client.post(
        f"/api/v1/users/{emp1}/schedules",
        headers=adm_h,
        json={
            "effective_from": "2026-06-01",
            "salary_type": "HOURLY",
            "base_salary_or_rate": "25.50",
            "time_bank_enabled": False,
            "days": night_days,
        },
    )
    assert s2_resp.status_code == 201, s2_resp.text
    s2 = s2_resp.json()
    night_monday = next(d for d in s2["days"] if d["day_of_week"] == 1)
    assert night_monday["expected_work_minutes"] == 420  # 7h liquidas noturnas

    # Verifica que v1 foi auto-encerrada em 2026-05-31
    all_scheds = (await client.get(f"/api/v1/users/{emp1}/schedules", headers=adm_h)).json()
    assert len(all_scheds) == 2
    v1_after = next(s for s in all_scheds if s["id"] == s1["id"])
    assert v1_after["effective_to"] == "2026-05-31"

    # Consulta ativa por data historica vs futura
    active_mar = (
        await client.get(f"/api/v1/users/{emp1}/schedules/active?on_date=2026-03-15", headers=adm_h)
    ).json()
    assert active_mar["id"] == s1["id"]

    active_jul = (
        await client.get(f"/api/v1/users/{emp1}/schedules/active?on_date=2026-07-10", headers=adm_h)
    ).json()
    assert active_jul["id"] == s2["id"]

    # Sobreposicao deve ser bloqueada com 409 Conflict
    overlap_resp = await client.post(
        f"/api/v1/users/{emp1}/schedules",
        headers=adm_h,
        json={
            "effective_from": "2026-03-01",
            "effective_to": "2026-04-01",
            "salary_type": "MONTHLY",
            "base_salary_or_rate": "4000.00",
            "days": _standard_week_days(),
        },
    )
    assert overlap_resp.status_code == 409

    # Maria (FUNCIONARIO) pode consultar propria jornada, mas NAO a de Pedro e NAO pode editar
    maria_h = await _login_headers(client, "maria@fabrica.com.br", "PasswordM123!")
    assert (
        await client.get(f"/api/v1/users/{emp1}/schedules/active?on_date=2026-07-10", headers=maria_h)
    ).status_code == 200
    assert (await client.get(f"/api/v1/users/{emp2}/schedules", headers=maria_h)).status_code == 403
    assert (
        await client.patch(
            f"/api/v1/schedules/{s2['id']}",
            headers=maria_h,
            json={"base_salary_or_rate": "9999.00"},
        )
    ).status_code == 403

    # Jornada de estagiario para Pedro: 08:00-14:00 com intervalo flexivel de 15 min -> 345 min liquidos
    intern_days = [
        {"day_of_week": 0, "is_workday": False},
        {"day_of_week": 6, "is_workday": False},
    ] + [
        {
            "day_of_week": dow,
            "is_workday": True,
            "expected_entry": "08:00:00",
            "expected_break_minutes": 15,
            "expected_exit": "14:00:00",
        }
        for dow in range(1, 6)
    ]
    intern_resp = await client.post(
        f"/api/v1/users/{emp2}/schedules",
        headers=adm_h,
        json={
            "effective_from": "2026-01-01",
            "salary_type": "MONTHLY",
            "base_salary_or_rate": "1500.00",
            "monthly_hours_divisor": 150,
            "days": intern_days,
        },
    )
    assert intern_resp.status_code == 201, intern_resp.text
    intern_mon = next(d for d in intern_resp.json()["days"] if d["day_of_week"] == 1)
    assert intern_mon["expected_break_minutes"] == 15
    assert intern_mon["expected_break_start"] is None
    assert intern_mon["expected_work_minutes"] == 345

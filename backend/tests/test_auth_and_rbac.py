from decimal import Decimal

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import hash_secret
from app.core.timezone import now_utc, work_date_from_utc
from app.models.enums import AuthMethod, PunchType, UserRole
from app.models.organization import Organization
from app.models.punch import TimeEntry
from app.models.user import User
from app.services.seed_service import seed_master_admin


async def _login(client: AsyncClient, email: str, password: str) -> dict:
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return resp.json()


@pytest.mark.asyncio
async def test_health_check(client: AsyncClient) -> None:
    resp = await client.get("/api/v1/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["database"] == "ok"
    assert data["timezone"] == "America/Sao_Paulo"


@pytest.mark.asyncio
async def test_seed_master_idempotent_and_login(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    master1, created1 = await seed_master_admin(db_session)
    master2, created2 = await seed_master_admin(db_session)
    assert created1 is True
    assert created2 is False
    assert master1.id == master2.id
    assert master1.role == UserRole.ADM_MASTER
    assert master1.organization_id is None

    # Login invalido
    bad_resp = await client.post(
        "/api/v1/auth/login",
        json={"email": settings.seed_master_email, "password": "WrongPassword123!"},
    )
    assert bad_resp.status_code == 401

    # Login valido
    login_resp = await client.post(
        "/api/v1/auth/login",
        json={"email": settings.seed_master_email, "password": settings.seed_master_password},
    )
    assert login_resp.status_code == 200
    body = login_resp.json()
    assert body["user"]["role"] == "ADM_MASTER"
    assert settings.refresh_cookie_name in login_resp.cookies

    me_resp = await client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {body['access_token']}"},
    )
    assert me_resp.status_code == 200
    assert me_resp.json()["email"] == settings.seed_master_email.lower()


@pytest.mark.asyncio
async def test_refresh_token_rotation_and_reuse_detection(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    await seed_master_admin(db_session)

    login_resp = await client.post(
        "/api/v1/auth/login",
        json={"email": settings.seed_master_email, "password": settings.seed_master_password},
    )
    assert login_resp.status_code == 200
    token_v1 = login_resp.cookies.get(settings.refresh_cookie_name)
    assert token_v1

    # Rotacao valida v1 -> v2
    client.cookies.set(settings.refresh_cookie_name, token_v1)
    refresh_resp = await client.post("/api/v1/auth/refresh")
    assert refresh_resp.status_code == 200
    token_v2 = refresh_resp.cookies.get(settings.refresh_cookie_name)
    assert token_v2 and token_v2 != token_v1

    # Reuso de v1 ja rotacionado deve falhar E revogar toda a familia (incluindo v2)
    client.cookies.set(settings.refresh_cookie_name, token_v1)
    reuse_resp = await client.post("/api/v1/auth/refresh")
    assert reuse_resp.status_code == 401

    client.cookies.set(settings.refresh_cookie_name, token_v2)
    after_revocation_resp = await client.post("/api/v1/auth/refresh")
    assert after_revocation_resp.status_code == 401


@pytest.mark.asyncio
async def test_rbac_and_strict_multi_tenant_isolation(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    await seed_master_admin(db_session)

    # Cria 2 organizacoes
    org_a = Organization(name="Empresa Alpha", cnpj_or_doc="11.111.111/0001-11")
    org_b = Organization(name="Empresa Beta", cnpj_or_doc="22.222.222/0001-22")
    db_session.add_all([org_a, org_b])
    await db_session.flush()

    adm_a = User(
        organization_id=org_a.id,
        full_name="Admin Alpha",
        email="adm@alpha.com.br",
        employee_code="A001",
        password_hash=hash_secret("AlphaPass123!"),
        role=UserRole.ADM,
    )
    emp_a = User(
        organization_id=org_a.id,
        full_name="Func Alpha",
        email="func@alpha.com.br",
        employee_code="A002",
        password_hash=hash_secret("AlphaPass123!"),
        role=UserRole.FUNCIONARIO,
    )
    adm_b = User(
        organization_id=org_b.id,
        full_name="Admin Beta",
        email="adm@beta.com.br",
        employee_code="B001",
        password_hash=hash_secret("BetaPass123!"),
        role=UserRole.ADM,
    )
    emp_b = User(
        organization_id=org_b.id,
        full_name="Func Beta",
        email="func@beta.com.br",
        employee_code="B002",
        password_hash=hash_secret("BetaPass123!"),
        role=UserRole.FUNCIONARIO,
    )
    db_session.add_all([adm_a, emp_a, adm_b, emp_b])
    await db_session.commit()

    # Login dos perfis
    master_auth = await _login(client, settings.seed_master_email, settings.seed_master_password)
    adm_a_auth = await _login(client, "adm@alpha.com.br", "AlphaPass123!")
    emp_a_auth = await _login(client, "func@alpha.com.br", "AlphaPass123!")

    master_headers = {"Authorization": f"Bearer {master_auth['access_token']}"}
    adm_a_headers = {"Authorization": f"Bearer {adm_a_auth['access_token']}"}
    emp_a_headers = {"Authorization": f"Bearer {emp_a_auth['access_token']}"}

    # ADM_MASTER lista todas as organizacoes
    resp_master = await client.get("/api/v1/admin/organizations", headers=master_headers)
    assert resp_master.status_code == 200
    assert len(resp_master.json()) == 2

    # ADM e FUNCIONARIO NAO podem acessar rotas de ADM_MASTER
    assert (await client.get("/api/v1/admin/organizations", headers=adm_a_headers)).status_code == 403
    assert (await client.get("/api/v1/admin/organizations", headers=emp_a_headers)).status_code == 403

    # FUNCIONARIO NAO pode listar usuarios da organizacao
    assert (
        await client.get("/api/v1/organizations/current/users", headers=emp_a_headers)
    ).status_code == 403

    # ADM Alpha ve apenas usuarios da Org Alpha
    resp_users_a = await client.get("/api/v1/organizations/current/users", headers=adm_a_headers)
    assert resp_users_a.status_code == 200
    returned_emails = {u["email"] for u in resp_users_a.json()}
    assert returned_emails == {"adm@alpha.com.br", "func@alpha.com.br"}

    # Prevencao de IDOR: ADM Alpha tenta ler usuario da Org Beta por UUID direto -> 404
    resp_idor = await client.get(
        f"/api/v1/organizations/current/users/{emp_b.id}",
        headers=adm_a_headers,
    )
    assert resp_idor.status_code == 404

    # Mas ADM Alpha consegue ler funcionario da propria Org Alpha -> 200
    resp_own = await client.get(
        f"/api/v1/organizations/current/users/{emp_a.id}",
        headers=adm_a_headers,
    )
    assert resp_own.status_code == 200
    assert resp_own.json()["email"] == "func@alpha.com.br"

    # Suspender Org Alpha bloqueia imediatamente o token ja emitido do ADM Alpha
    org_a.is_active = False
    await db_session.commit()
    resp_suspended = await client.get("/api/v1/organizations/current", headers=adm_a_headers)
    assert resp_suspended.status_code == 403


@pytest.mark.asyncio
async def test_time_entries_database_immutability(db_session: AsyncSession) -> None:
    """Garante que time_entries e estritamente append-only no nivel do PostgreSQL."""
    org = Organization(name="Empresa Imutavel", cnpj_or_doc="33.333.333/0001-33")
    db_session.add(org)
    await db_session.flush()

    user = User(
        organization_id=org.id,
        full_name="Colaborador Teste",
        email="colab@imutavel.com.br",
        employee_code="C001",
        password_hash=hash_secret("ColabPass123!"),
        role=UserRole.FUNCIONARIO,
    )
    db_session.add(user)
    await db_session.flush()

    utc_now = now_utc()
    entry = TimeEntry(
        nsr=1,
        organization_id=org.id,
        user_id=user.id,
        work_date=work_date_from_utc(utc_now),
        entry_type=PunchType.ENTRADA,
        recorded_at_utc=utc_now,
        auth_method=AuthMethod.PIN,
        latitude=Decimal("-23.5505200"),
        longitude=Decimal("-46.6333080"),
        previous_hash="0" * 64,
        record_hash="a" * 64,
    )
    db_session.add(entry)
    await db_session.commit()
    entry_id = entry.id

    # UPDATE deve falhar pela trigger trg_time_entries_immutable
    with pytest.raises(DBAPIError):
        await db_session.execute(
            update(TimeEntry).where(TimeEntry.id == entry_id).values(nsr=999)
        )
        await db_session.commit()
    await db_session.rollback()

    # DELETE deve falhar pela trigger trg_time_entries_immutable
    with pytest.raises(DBAPIError):
        await db_session.execute(delete(TimeEntry).where(TimeEntry.id == entry_id))
        await db_session.commit()
    await db_session.rollback()

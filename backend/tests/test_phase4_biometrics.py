import base64

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.audit import AuditLog
from app.models.biometric import FaceEmbedding
from app.services.seed_service import seed_master_admin


def _b64(payload: bytes) -> str:
    return base64.b64encode(payload).decode("ascii")


def _person_angles(person_id: str) -> list[str]:
    return [
        _b64(f"PERSON:{person_id}:front".encode("utf-8")),
        _b64(f"PERSON:{person_id}:left".encode("utf-8")),
        _b64(f"PERSON:{person_id}:right".encode("utf-8")),
    ]


async def _login_headers(client: AsyncClient, email: str, password: str) -> dict[str, str]:
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


async def _setup_org(
    client: AsyncClient,
    db_session: AsyncSession,
    *,
    cnpj: str,
    adm_email: str,
    emp_name: str,
    emp_email: str,
    emp_code: str,
    totem_email: str,
) -> dict:
    await seed_master_admin(db_session)
    master_h = await _login_headers(client, settings.seed_master_email, settings.seed_master_password)

    org_id = (
        await client.post(
            "/api/v1/admin/organizations",
            headers=master_h,
            json={"name": f"Org {cnpj}", "cnpj_or_doc": cnpj},
        )
    ).json()["id"]

    await client.post(
        f"/api/v1/admin/organizations/{org_id}/admins",
        headers=master_h,
        json={"full_name": "Admin Org", "email": adm_email, "password": "AdminPassword123!"},
    )
    adm_h = await _login_headers(client, adm_email, "AdminPassword123!")

    emp_id = (
        await client.post(
            "/api/v1/users",
            headers=adm_h,
            json={
                "full_name": emp_name,
                "email": emp_email,
                "employee_code": emp_code,
                "password": "EmpPassword123!",
                "pin": "123456",
                "role": "FUNCIONARIO",
            },
        )
    ).json()["id"]
    emp_h = await _login_headers(client, emp_email, "EmpPassword123!")

    await client.post(
        "/api/v1/users",
        headers=adm_h,
        json={
            "full_name": "Totem Recepcao",
            "email": totem_email,
            "password": "TotemPassword123!",
            "role": "TOTEM",
        },
    )
    totem_h = await _login_headers(client, totem_email, "TotemPassword123!")

    return {
        "org_id": org_id,
        "adm_h": adm_h,
        "emp_id": emp_id,
        "emp_h": emp_h,
        "totem_h": totem_h,
    }


@pytest.mark.asyncio
async def test_facial_enrollment_lgpd_validations_and_reenrollment(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    ctx = await _setup_org(
        client,
        db_session,
        cnpj="71.000.000/0001-71",
        adm_email="adm@bio1.com.br",
        emp_name="Lucas Andrade",
        emp_email="lucas@bio1.com.br",
        emp_code="B001",
        totem_email="totem@bio1.com.br",
    )

    # 1) Sem consentimento LGPD e record_consent=False -> 400
    no_consent = await client.post(
        f"/api/v1/users/{ctx['emp_id']}/biometrics/enroll",
        headers=ctx["adm_h"],
        json={"images_base64": _person_angles("lucas"), "record_consent": False},
    )
    assert no_consent.status_code == 400

    # 2) Rosto ausente / multiplos rostos / pessoas diferentes nos 3 angulos -> 422
    no_face = await client.post(
        f"/api/v1/users/{ctx['emp_id']}/biometrics/enroll",
        headers=ctx["adm_h"],
        json={
            "images_base64": [
                _b64(b"NO_FACE"),
                _b64(b"PERSON:lucas:left"),
                _b64(b"PERSON:lucas:right"),
            ],
            "record_consent": True,
        },
    )
    assert no_face.status_code == 422

    multi_face = await client.post(
        f"/api/v1/users/{ctx['emp_id']}/biometrics/enroll",
        headers=ctx["adm_h"],
        json={
            "images_base64": [
                _b64(b"PERSON:lucas:front"),
                _b64(b"MULTI_FACE"),
                _b64(b"PERSON:lucas:right"),
            ],
            "record_consent": True,
        },
    )
    assert multi_face.status_code == 422

    mixed_people = await client.post(
        f"/api/v1/users/{ctx['emp_id']}/biometrics/enroll",
        headers=ctx["adm_h"],
        json={
            "images_base64": [
                _b64(b"PERSON:lucas:front"),
                _b64(b"PERSON:outra_pessoa:left"),
                _b64(b"PERSON:lucas:right"),
            ],
            "record_consent": True,
        },
    )
    assert mixed_people.status_code == 422

    # 3) Cadastro valido com 3 angulos e aceite LGPD -> 201
    ok_enroll = await client.post(
        f"/api/v1/users/{ctx['emp_id']}/biometrics/enroll",
        headers=ctx["adm_h"],
        json={"images_base64": _person_angles("lucas"), "record_consent": True},
    )
    assert ok_enroll.status_code == 201, ok_enroll.text
    body = ok_enroll.json()
    assert body["enrolled_count"] == 3
    assert body["model_version"] == "stub:v1"
    assert body["biometric_consent_at"] is not None

    # Confirma status biometrico e has_biometrics na listagem de usuarios
    bio_status = (
        await client.get(f"/api/v1/users/{ctx['emp_id']}/biometrics", headers=ctx["emp_h"])
    ).json()
    assert bio_status["is_enrolled"] is True
    assert bio_status["enrolled_embeddings_count"] == 3

    users_list = (await client.get("/api/v1/users", headers=ctx["adm_h"])).json()
    lucas_item = next(u for u in users_list if u["id"] == ctx["emp_id"])
    assert lucas_item["has_biometrics"] is True

    # 4) Recadastro desativa os 3 vetores anteriores e ativa 3 novos
    reenroll = await client.post(
        f"/api/v1/users/{ctx['emp_id']}/biometrics/enroll",
        headers=ctx["adm_h"],
        json={"images_base64": _person_angles("lucas"), "record_consent": False},
    )
    assert reenroll.status_code == 201

    all_embs = (
        await db_session.execute(
            select(FaceEmbedding).where(FaceEmbedding.user_id == ctx["emp_id"])
        )
    ).scalars().all()
    assert len(all_embs) == 6
    assert sum(1 for e in all_embs if e.is_active) == 3
    assert sum(1 for e in all_embs if not e.is_active) == 3

    # 5) FUNCIONARIO nao pode cadastrar nem revogar biometria (403)
    assert (
        await client.post(
            f"/api/v1/users/{ctx['emp_id']}/biometrics/enroll",
            headers=ctx["emp_h"],
            json={"images_base64": _person_angles("lucas"), "record_consent": True},
        )
    ).status_code == 403
    assert (
        await client.delete(f"/api/v1/users/{ctx['emp_id']}/biometrics", headers=ctx["emp_h"])
    ).status_code == 403


@pytest.mark.asyncio
async def test_individual_1to1_facial_punch_and_lgpd_revocation(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    ctx = await _setup_org(
        client,
        db_session,
        cnpj="72.000.000/0001-72",
        adm_email="adm@bio2.com.br",
        emp_name="Camila Rocha",
        emp_email="camila@bio2.com.br",
        emp_code="B002",
        totem_email="totem@bio2.com.br",
    )

    # Sem cadastro facial ainda -> 400
    not_enrolled = await client.post(
        "/api/v1/punches/facial",
        headers=ctx["emp_h"],
        json={
            "image_base64": _b64(b"PERSON:camila:front"),
            "latitude": "-23.5505200",
            "longitude": "-46.6333080",
        },
    )
    assert not_enrolled.status_code == 400

    # Cadastra biometria
    enroll = await client.post(
        f"/api/v1/users/{ctx['emp_id']}/biometrics/enroll",
        headers=ctx["adm_h"],
        json={"images_base64": _person_angles("camila"), "record_consent": True},
    )
    assert enroll.status_code == 201

    # Rosto de outra pessoa -> 401 + audit log FACIAL_AUTH_FAILED
    wrong_face = await client.post(
        "/api/v1/punches/facial",
        headers=ctx["emp_h"],
        json={
            "image_base64": _b64(b"PERSON:impostor:front"),
            "latitude": "-23.5505200",
            "longitude": "-46.6333080",
        },
    )
    assert wrong_face.status_code == 401
    failed_logs = (
        await db_session.execute(select(AuditLog).where(AuditLog.action == "FACIAL_AUTH_FAILED"))
    ).scalars().all()
    assert len(failed_logs) == 1

    # Rosto da Camila -> 201 com auth_method=FACIAL, facial_confidence alto e cadeia SHA-256 valida
    ok_punch = await client.post(
        "/api/v1/punches/facial",
        headers=ctx["emp_h"],
        json={
            "image_base64": _b64(b"PERSON:camila:probe"),
            "latitude": "-23.5505200",
            "longitude": "-46.6333080",
        },
    )
    assert ok_punch.status_code == 201, ok_punch.text
    p = ok_punch.json()
    assert p["auth_method"] == "FACIAL"
    assert p["entry_type"] == "ENTRADA"
    assert p["nsr"] == 1
    assert float(p["facial_confidence"]) >= 0.90

    integrity = (await client.get("/api/v1/punches/integrity", headers=ctx["adm_h"])).json()
    assert integrity["is_valid"] is True
    assert integrity["total_entries"] == 1

    # Revogacao LGPD -> bloqueia novas batidas faciais imediatamente
    rev = await client.delete(f"/api/v1/users/{ctx['emp_id']}/biometrics", headers=ctx["adm_h"])
    assert rev.status_code == 200
    after_revoke = await client.post(
        "/api/v1/punches/facial",
        headers=ctx["emp_h"],
        json={
            "image_base64": _b64(b"PERSON:camila:front"),
            "latitude": "-23.5505200",
            "longitude": "-46.6333080",
        },
    )
    assert after_revoke.status_code == 400


@pytest.mark.asyncio
async def test_totem_1ton_facial_confirmation_and_multi_tenant_isolation(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    org_a = await _setup_org(
        client,
        db_session,
        cnpj="73.000.000/0001-73",
        adm_email="adm@bioa.com.br",
        emp_name="Rafael Souza",
        emp_email="rafael@bioa.com.br",
        emp_code="A101",
        totem_email="totem@bioa.com.br",
    )
    org_b = await _setup_org(
        client,
        db_session,
        cnpj="74.000.000/0001-74",
        adm_email="adm@biob.com.br",
        emp_name="Juliana Lima",
        emp_email="juliana@biob.com.br",
        emp_code="B202",
        totem_email="totem@biob.com.br",
    )

    # Cadastra Rafael na Org A e Juliana na Org B
    assert (
        await client.post(
            f"/api/v1/users/{org_a['emp_id']}/biometrics/enroll",
            headers=org_a["adm_h"],
            json={"images_base64": _person_angles("rafael"), "record_consent": True},
        )
    ).status_code == 201
    assert (
        await client.post(
            f"/api/v1/users/{org_b['emp_id']}/biometrics/enroll",
            headers=org_b["adm_h"],
            json={"images_base64": _person_angles("juliana"), "record_consent": True},
        )
    ).status_code == 201

    # 1) Totem Org A identifica Rafael -> retorna nome, matricula, confianca e token de confirmacao
    ident_resp = await client.post(
        "/api/v1/punches/totem/identify-facial",
        headers=org_a["totem_h"],
        json={"image_base64": _b64(b"PERSON:rafael:front")},
    )
    assert ident_resp.status_code == 200, ident_resp.text
    ident = ident_resp.json()
    assert ident["user_id"] == org_a["emp_id"]
    assert ident["full_name"] == "Rafael Souza"
    assert ident["employee_code"] == "A101"
    assert ident["next_expected_entry"] == "ENTRADA"
    assert float(ident["facial_confidence"]) >= 0.95
    confirm_token = ident["facial_confirmation_token"]

    # 2) Isolamento cross-tenant: Totem Org B NAO consegue identificar Rafael (401)
    cross_ident = await client.post(
        "/api/v1/punches/totem/identify-facial",
        headers=org_b["totem_h"],
        json={"image_base64": _b64(b"PERSON:rafael:front")},
    )
    assert cross_ident.status_code == 401

    # 3) Isolamento de token: Totem Org B NAO pode usar confirm_token da Org A (403)
    stolen_token = await client.post(
        "/api/v1/punches/facial",
        headers=org_b["totem_h"],
        json={
            "facial_confirmation_token": confirm_token,
            "expected_user_id": org_a["emp_id"],
            "latitude": "-23.5505200",
            "longitude": "-46.6333080",
        },
    )
    assert stolen_token.status_code == 403

    # 4) FUNCIONARIO NAO pode chamar identify-facial (403) nem usar confirm_token (403)
    assert (
        await client.post(
            "/api/v1/punches/totem/identify-facial",
            headers=org_a["emp_h"],
            json={"image_base64": _b64(b"PERSON:rafael:front")},
        )
    ).status_code == 403
    assert (
        await client.post(
            "/api/v1/punches/facial",
            headers=org_a["emp_h"],
            json={
                "facial_confirmation_token": confirm_token,
                "latitude": "-23.5505200",
                "longitude": "-46.6333080",
            },
        )
    ).status_code == 403

    # 5) Totem Org A confirma o ponto na tela de confirmacao -> 201
    confirm_resp = await client.post(
        "/api/v1/punches/facial",
        headers=org_a["totem_h"],
        json={
            "facial_confirmation_token": confirm_token,
            "expected_user_id": org_a["emp_id"],
            "latitude": "-23.5505200",
            "longitude": "-46.6333080",
        },
    )
    assert confirm_resp.status_code == 201, confirm_resp.text
    entry = confirm_resp.json()
    assert entry["user_id"] == org_a["emp_id"]
    assert entry["auth_method"] == "FACIAL"
    assert entry["entry_type"] == "ENTRADA"

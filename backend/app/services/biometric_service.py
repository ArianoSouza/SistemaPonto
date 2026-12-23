import uuid
from decimal import Decimal, ROUND_HALF_UP

from fastapi import HTTPException, status
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.timezone import now_utc
from app.models.biometric import FaceEmbedding
from app.models.enums import UserRole
from app.models.user import User
from app.services.audit_service import record_audit_log
from app.services.biometrics import (
    BiometricError,
    InvalidImageError,
    LowQualityFaceError,
    MultipleFacesDetectedError,
    NoFaceDetectedError,
    cosine_similarity,
    decode_base64_image,
    get_biometric_provider,
)

CONFIDENCE_QUANT = Decimal("0.0001")


def _quantize_confidence(value: float) -> Decimal:
    clamped = max(0.0, min(1.0, value))
    return Decimal(str(clamped)).quantize(CONFIDENCE_QUANT, rounding=ROUND_HALF_UP)


def _translate_biometric_error(exc: BiometricError) -> HTTPException:
    if isinstance(
        exc,
        (InvalidImageError, NoFaceDetectedError, MultipleFacesDetectedError, LowQualityFaceError),
    ):
        return HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=str(exc),
        )
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail=str(exc),
    )


async def get_user_biometric_status(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user: User,
) -> dict:
    provider = get_biometric_provider()
    rows = (
        await db.execute(
            select(FaceEmbedding.model_version).where(
                FaceEmbedding.organization_id == organization_id,
                FaceEmbedding.user_id == user.id,
                FaceEmbedding.is_active.is_(True),
            )
        )
    ).scalars().all()

    count = len(rows)
    active_model = rows[0] if rows else None
    compatible_count = sum(1 for mv in rows if mv == provider.model_version)
    needs_reenrollment = count > 0 and compatible_count == 0

    return {
        "user_id": user.id,
        "has_consent": user.biometric_consent_at is not None,
        "biometric_consent_at": user.biometric_consent_at,
        "enrolled_embeddings_count": count,
        "active_model_version": active_model,
        "current_model_version": provider.model_version,
        "is_enrolled": compatible_count > 0,
        "needs_reenrollment": needs_reenrollment,
    }


async def get_org_users_with_active_biometrics(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
) -> set[uuid.UUID]:
    provider = get_biometric_provider()
    rows = (
        await db.execute(
            select(FaceEmbedding.user_id)
            .where(
                FaceEmbedding.organization_id == organization_id,
                FaceEmbedding.is_active.is_(True),
                FaceEmbedding.model_version == provider.model_version,
            )
            .distinct()
        )
    ).scalars().all()
    return set(rows)


async def enroll_user_faces(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user: User,
    images_base64: list[str],
    record_consent: bool,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> dict:
    """
    Cadastra ou recadastra os vetores faciais (3+ angulos) de um colaborador.
    - Exige consentimento LGPD (biometric_consent_at ou record_consent=True).
    - Valida que todas as fotos possuem exatamente 1 rosto e pertencem a mesma pessoa.
    - Armazena APENAS os embeddings matematicos (VECTOR(512)) e descarta as imagens cruas.
    """
    if user.role == UserRole.TOTEM:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Contas com perfil TOTEM nao possuem biometria facial.",
        )

    if user.biometric_consent_at is None and not record_consent:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Consentimento LGPD obrigatorio antes do cadastro de biometria facial.",
        )

    provider = get_biometric_provider()
    extracted = []
    for idx, raw_b64 in enumerate(images_base64, start=1):
        try:
            img_bytes = decode_base64_image(raw_b64)
            res = await provider.extract_embedding(img_bytes)
        except BiometricError as exc:
            err = _translate_biometric_error(exc)
            raise HTTPException(
                status_code=err.status_code,
                detail=f"Captura #{idx}: {err.detail}",
            ) from exc
        extracted.append(res)

    # Verifica consistencia entre os 3 angulos (garante que sao da mesma pessoa)
    min_pair_sim = 1.0
    for i in range(len(extracted)):
        for j in range(i + 1, len(extracted)):
            sim = cosine_similarity(extracted[i].embedding, extracted[j].embedding)
            if sim < min_pair_sim:
                min_pair_sim = sim

    if min_pair_sim < settings.biometric_enroll_consistency_threshold:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=(
                "As capturas faciais nao parecem ser da mesma pessoa ou tiveram movimento excessivo "
                f"(similaridade minima {min_pair_sim:.2f}). Repita o cadastro em ambiente iluminado."
            ),
        )

    if user.biometric_consent_at is None and record_consent:
        user.biometric_consent_at = now_utc()
        await record_audit_log(
            db,
            action="BIOMETRIC_CONSENT_RECORDED",
            entity_type="user",
            organization_id=organization_id,
            actor_user_id=actor_user_id,
            entity_id=user.id,
            new_values={"biometric_consent_at": user.biometric_consent_at.isoformat()},
            ip_address=ip_address,
        )

    # Desativa embeddings antigos deste colaborador (recadastro seguro)
    await db.execute(
        update(FaceEmbedding)
        .where(
            FaceEmbedding.organization_id == organization_id,
            FaceEmbedding.user_id == user.id,
            FaceEmbedding.is_active.is_(True),
        )
        .values(is_active=False)
    )

    for res in extracted:
        db.add(
            FaceEmbedding(
                organization_id=organization_id,
                user_id=user.id,
                embedding=res.embedding,
                model_version=res.model_version,
                is_active=True,
            )
        )

    await record_audit_log(
        db,
        action="BIOMETRIC_FACE_ENROLLED",
        entity_type="user",
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        entity_id=user.id,
        new_values={
            "enrolled_count": len(extracted),
            "model_version": provider.model_version,
            "min_consistency_score": str(_quantize_confidence(min_pair_sim)),
        },
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(user)

    assert user.biometric_consent_at is not None
    return {
        "user_id": user.id,
        "enrolled_count": len(extracted),
        "model_version": provider.model_version,
        "min_consistency_score": _quantize_confidence(min_pair_sim),
        "biometric_consent_at": user.biometric_consent_at,
    }


async def revoke_user_faces(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user: User,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> int:
    """Desativa todos os vetores faciais ativos do colaborador (conformidade LGPD)."""
    count_res = await db.execute(
        select(func.count(FaceEmbedding.id)).where(
            FaceEmbedding.organization_id == organization_id,
            FaceEmbedding.user_id == user.id,
            FaceEmbedding.is_active.is_(True),
        )
    )
    active_count = int(count_res.scalar_one())

    if active_count > 0:
        await db.execute(
            update(FaceEmbedding)
            .where(
                FaceEmbedding.organization_id == organization_id,
                FaceEmbedding.user_id == user.id,
                FaceEmbedding.is_active.is_(True),
            )
            .values(is_active=False)
        )

    await record_audit_log(
        db,
        action="BIOMETRIC_FACE_REVOKED",
        entity_type="user",
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        entity_id=user.id,
        new_values={"revoked_embeddings": active_count},
        ip_address=ip_address,
    )
    await db.commit()
    return active_count


async def verify_user_face_1to1(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user: User,
    image_base64: str,
    actor_user_id: uuid.UUID,
    ip_address: str | None = None,
) -> Decimal:
    """
    Validacao 1:1 para Modo Individual: compara a captura exclusivamente contra
    os embeddings ativos do usuario autenticado na propria organizacao.
    """
    provider = get_biometric_provider()
    try:
        img_bytes = decode_base64_image(image_base64)
        extraction = await provider.extract_embedding(img_bytes)
    except BiometricError as exc:
        raise _translate_biometric_error(exc) from exc

    distance_expr = FaceEmbedding.embedding.cosine_distance(extraction.embedding).label("distance")
    rows = (
        await db.execute(
            select(FaceEmbedding.model_version, distance_expr)
            .where(
                FaceEmbedding.organization_id == organization_id,
                FaceEmbedding.user_id == user.id,
                FaceEmbedding.is_active.is_(True),
            )
            .order_by(distance_expr.asc())
        )
    ).all()

    if not rows:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Biometria facial ainda nao cadastrada para este usuario. Solicite ao administrador ou use PIN.",
        )

    compatible = [row for row in rows if row.model_version == provider.model_version]
    if not compatible:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "O modelo facial do servidor foi atualizado. "
                "Solicite ao administrador o recadastro facial ou utilize o PIN."
            ),
        )

    best_distance = float(compatible[0].distance)
    best_similarity = 1.0 - best_distance
    confidence = _quantize_confidence(best_similarity)

    if best_similarity < settings.biometric_match_threshold:
        await record_audit_log(
            db,
            action="FACIAL_AUTH_FAILED",
            entity_type="user",
            organization_id=organization_id,
            actor_user_id=actor_user_id,
            entity_id=user.id,
            new_values={
                "similarity": str(confidence),
                "threshold": settings.biometric_match_threshold,
                "model_version": provider.model_version,
            },
            ip_address=ip_address,
        )
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Rosto nao reconhecido. Tente novamente em local bem iluminado ou use o PIN.",
        )

    return confidence


async def identify_user_face_1ton_for_totem(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    totem_user_id: uuid.UUID,
    image_base64: str,
    ip_address: str | None = None,
) -> tuple[User, Decimal]:
    """
    Identificacao 1:N via pgvector HNSW restrita estritamente a organizacao do TOTEM.
    Aplica threshold minimo e margem anti-ambiguidade entre o 1o e o 2o colaborador mais proximo.
    """
    provider = get_biometric_provider()
    try:
        img_bytes = decode_base64_image(image_base64)
        extraction = await provider.extract_embedding(img_bytes)
    except BiometricError as exc:
        raise _translate_biometric_error(exc) from exc

    distance_expr = FaceEmbedding.embedding.cosine_distance(extraction.embedding).label("distance")
    rows = (
        await db.execute(
            select(User, distance_expr)
            .join(FaceEmbedding, FaceEmbedding.user_id == User.id)
            .where(
                FaceEmbedding.organization_id == organization_id,
                FaceEmbedding.is_active.is_(True),
                FaceEmbedding.model_version == provider.model_version,
                User.organization_id == organization_id,
                User.is_active.is_(True),
                User.role != UserRole.TOTEM,
            )
            .order_by(distance_expr.asc())
            .limit(20)
        )
    ).all()

    if not rows:
        await record_audit_log(
            db,
            action="TOTEM_FACIAL_IDENTIFY_FAILED",
            entity_type="user",
            organization_id=organization_id,
            actor_user_id=totem_user_id,
            new_values={"reason": "no_enrolled_faces", "model_version": provider.model_version},
            ip_address=ip_address,
        )
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Nenhuma biometria facial compativel cadastrada nesta organizacao. Utilize o PIN.",
        )

    # Agrega melhor similaridade por colaborador (cada usuario pode ter 3+ angulos cadastrados)
    best_by_user: dict[uuid.UUID, tuple[User, float]] = {}
    for user_obj, dist in rows:
        sim = 1.0 - float(dist)
        prev = best_by_user.get(user_obj.id)
        if prev is None or sim > prev[1]:
            best_by_user[user_obj.id] = (user_obj, sim)

    ranked = sorted(best_by_user.values(), key=lambda pair: pair[1], reverse=True)
    top_user, top_sim = ranked[0]
    second_sim = ranked[1][1] if len(ranked) > 1 else None

    top_conf = _quantize_confidence(top_sim)
    margin_ok = (
        second_sim is None
        or (top_sim - second_sim) >= settings.biometric_min_separation_margin
    )

    if top_sim < settings.biometric_match_threshold or not margin_ok:
        await record_audit_log(
            db,
            action="TOTEM_FACIAL_IDENTIFY_FAILED",
            entity_type="user",
            organization_id=organization_id,
            actor_user_id=totem_user_id,
            new_values={
                "top_similarity": str(top_conf),
                "second_similarity": str(_quantize_confidence(second_sim)) if second_sim is not None else None,
                "ambiguous": not margin_ok,
                "model_version": provider.model_version,
            },
            ip_address=ip_address,
        )
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Rosto nao reconhecido com seguranca. Tente novamente ou utilize o PIN.",
        )

    await record_audit_log(
        db,
        action="TOTEM_FACIAL_IDENTIFY_SUCCESS",
        entity_type="user",
        organization_id=organization_id,
        actor_user_id=totem_user_id,
        entity_id=top_user.id,
        new_values={
            "confidence": str(top_conf),
            "model_version": provider.model_version,
        },
        ip_address=ip_address,
    )
    await db.commit()
    return top_user, top_conf

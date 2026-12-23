import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.deps import (
    TenantContext,
    get_client_ip,
    get_current_tenant_context,
    require_roles,
)
from app.db.session import get_db
from app.models.enums import UserRole
from app.schemas.biometric import (
    BiometricStatusResponse,
    FaceEnrollRequest,
    FaceEnrollResponse,
    UserBiometricStatusResponse,
)
from app.schemas.common import MessageResponse
from app.services.biometric_service import (
    enroll_user_faces,
    get_user_biometric_status,
    revoke_user_faces,
)
from app.services.biometrics import get_biometric_provider
from app.services.user_service import get_org_user_or_404

router = APIRouter(tags=["biometrics"])


@router.get("/biometrics/status", response_model=BiometricStatusResponse)
async def get_biometrics_config(
    ctx: TenantContext = Depends(get_current_tenant_context),
) -> BiometricStatusResponse:
    provider = get_biometric_provider()
    return BiometricStatusResponse(
        provider=provider.provider_name,
        model_version=provider.model_version,
        match_threshold=settings.biometric_match_threshold,
    )


@router.get("/users/{user_id}/biometrics", response_model=UserBiometricStatusResponse)
async def get_user_biometrics(
    user_id: uuid.UUID,
    ctx: TenantContext = Depends(get_current_tenant_context),
    db: AsyncSession = Depends(get_db),
) -> UserBiometricStatusResponse:
    if ctx.role == UserRole.FUNCIONARIO and ctx.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Colaborador so pode consultar a propria biometria.",
        )
    if ctx.role == UserRole.TOTEM:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Permissao insuficiente para esta operacao.",
        )

    org_scope = None if ctx.role == UserRole.ADM_MASTER else ctx.organization_id
    user = await get_org_user_or_404(db, user_id=user_id, organization_id=org_scope)
    if user.organization_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="ADM_MASTER nao possui cadastro biometrico vinculado a organizacao.",
        )
    info = await get_user_biometric_status(db, organization_id=user.organization_id, user=user)
    return UserBiometricStatusResponse(**info)


@router.post(
    "/users/{user_id}/biometrics/enroll",
    response_model=FaceEnrollResponse,
    status_code=status.HTTP_201_CREATED,
)
async def enroll_user_biometrics(
    user_id: uuid.UUID,
    request: Request,
    payload: FaceEnrollRequest,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> FaceEnrollResponse:
    assert ctx.organization_id is not None
    user = await get_org_user_or_404(db, user_id=user_id, organization_id=ctx.organization_id)
    result = await enroll_user_faces(
        db,
        organization_id=ctx.organization_id,
        user=user,
        images_base64=payload.images_base64,
        record_consent=payload.record_consent,
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return FaceEnrollResponse(**result)


@router.delete("/users/{user_id}/biometrics", response_model=MessageResponse)
async def delete_user_biometrics(
    user_id: uuid.UUID,
    request: Request,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    assert ctx.organization_id is not None
    user = await get_org_user_or_404(db, user_id=user_id, organization_id=ctx.organization_id)
    revoked = await revoke_user_faces(
        db,
        organization_id=ctx.organization_id,
        user=user,
        actor_user_id=ctx.user_id,
        ip_address=get_client_ip(request),
    )
    return MessageResponse(message=f"Biometria facial revogada ({revoked} vetor(es) desativado(s)).")

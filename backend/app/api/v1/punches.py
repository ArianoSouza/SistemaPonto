import uuid
from datetime import date
from decimal import Decimal

import jwt
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.deps import (
    TenantContext,
    get_client_ip,
    require_org_admin,
    require_punch_actor,
    require_roles,
    require_tenant_user,
)
from app.core.rate_limit import limiter
from app.core.security import (
    create_facial_confirmation_token,
    decode_facial_confirmation_token,
)
from app.core.timezone import now_utc, to_local_tz
from app.db.session import get_db
from app.models.enums import AuthMethod, UserRole
from app.models.organization import Organization
from app.models.punch import TimeEntry
from app.models.user import User
from app.schemas.biometric import (
    FacialPunchRequest,
    TotemFacialIdentifyRequest,
    TotemFacialIdentifyResponse,
)
from app.schemas.punch import (
    ChainIntegrityResponse,
    NextPunchResponse,
    PinPunchRequest,
    TimeEntryResponse,
    TotemIdentifyRequest,
    TotemIdentifyResponse,
)
from app.services.biometric_service import (
    identify_user_face_1ton_for_totem,
    verify_user_face_1to1,
)
from app.services.punch_service import (
    determine_next_punch_type,
    get_expected_punch_sequence,
    identify_user_by_pin_for_totem,
    register_time_entry,
    resolve_target_user_for_pin_punch,
    resolve_work_date_and_entries,
    serialize_time_entry,
    verify_organization_chain,
)

router = APIRouter(prefix="/punches", tags=["punches"])


@router.get("/today/next", response_model=NextPunchResponse)
async def get_next_expected_punch(
    employee_code: str | None = Query(default=None),
    ctx: TenantContext = Depends(require_punch_actor),
    db: AsyncSession = Depends(get_db),
) -> NextPunchResponse:
    assert ctx.organization_id is not None
    target_user = await resolve_target_user_for_pin_punch(
        db,
        organization_id=ctx.organization_id,
        actor_user_id=ctx.user_id,
        actor_role=ctx.role,
        employee_code=employee_code,
        employee_email=None,
    )

    org_res = await db.execute(select(Organization).where(Organization.id == ctx.organization_id))
    org = org_res.scalar_one()

    utc_now = now_utc()
    work_date, entries = await resolve_work_date_and_entries(
        db,
        organization_id=org.id,
        user_id=target_user.id,
        recorded_at_utc=utc_now,
        org_timezone=org.timezone,
    )
    sequence = await get_expected_punch_sequence(
        db,
        organization_id=org.id,
        user_id=target_user.id,
        work_date=work_date,
        org_timezone=org.timezone,
    )
    next_entry = determine_next_punch_type(entries, sequence)
    return NextPunchResponse(
        user_id=target_user.id,
        work_date=work_date,
        completed_entries=[e.entry_type for e in entries],
        next_expected_entry=next_entry,
        server_time_utc=utc_now,
        server_time_local=to_local_tz(utc_now, org.timezone),
        timezone=org.timezone,
    )


@router.post("/totem/identify", response_model=TotemIdentifyResponse)
@limiter.limit(settings.rate_limit_pin_punch)
async def totem_identify_by_pin(
    request: Request,
    payload: TotemIdentifyRequest,
    ctx: TenantContext = Depends(require_roles(UserRole.TOTEM)),
    db: AsyncSession = Depends(get_db),
) -> TotemIdentifyResponse:
    assert ctx.organization_id is not None
    org = (
        await db.execute(select(Organization).where(Organization.id == ctx.organization_id))
    ).scalar_one()
    if not org.allow_pin_fallback:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Registro por PIN esta desabilitado para esta organizacao.",
        )

    user = await identify_user_by_pin_for_totem(
        db,
        organization_id=org.id,
        totem_user_id=ctx.user_id,
        raw_pin=payload.pin,
        ip_address=get_client_ip(request),
    )

    utc_now = now_utc()
    work_date, entries = await resolve_work_date_and_entries(
        db,
        organization_id=org.id,
        user_id=user.id,
        recorded_at_utc=utc_now,
        org_timezone=org.timezone,
    )
    sequence = await get_expected_punch_sequence(
        db,
        organization_id=org.id,
        user_id=user.id,
        work_date=work_date,
        org_timezone=org.timezone,
    )
    return TotemIdentifyResponse(
        user_id=user.id,
        full_name=user.full_name,
        employee_code=user.employee_code,
        work_date=work_date,
        completed_entries=[e.entry_type for e in entries],
        next_expected_entry=determine_next_punch_type(entries, sequence),
        server_time_utc=utc_now,
        server_time_local=to_local_tz(utc_now, org.timezone),
        timezone=org.timezone,
    )


@router.post("/pin", response_model=TimeEntryResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit(settings.rate_limit_pin_punch)
async def punch_with_pin(
    request: Request,
    payload: PinPunchRequest,
    ctx: TenantContext = Depends(require_punch_actor),
    db: AsyncSession = Depends(get_db),
) -> TimeEntryResponse:
    assert ctx.organization_id is not None
    target_user = await resolve_target_user_for_pin_punch(
        db,
        organization_id=ctx.organization_id,
        actor_user_id=ctx.user_id,
        actor_role=ctx.role,
        employee_code=payload.employee_code,
        employee_email=payload.employee_email,
        raw_pin=payload.pin,
        expected_user_id=payload.expected_user_id,
        ip_address=get_client_ip(request),
    )

    device_fp = payload.device_fingerprint or request.headers.get("user-agent")
    entry, org, distance_meters = await register_time_entry(
        db,
        organization_id=ctx.organization_id,
        target_user=target_user,
        actor_user_id=ctx.user_id,
        auth_method=AuthMethod.PIN,
        latitude=payload.latitude,
        longitude=payload.longitude,
        geo_accuracy_meters=payload.geo_accuracy_meters,
        requested_entry_type=payload.entry_type,
        client_reported_at=payload.client_reported_at,
        ip_address=get_client_ip(request),
        device_fingerprint=device_fp,
        pin_for_verification=payload.pin,
    )
    return TimeEntryResponse(
        **serialize_time_entry(entry, org_timezone=org.timezone, distance_meters=distance_meters)
    )


@router.post("/totem/identify-facial", response_model=TotemFacialIdentifyResponse)
@limiter.limit(settings.rate_limit_facial_punch)
async def totem_identify_by_face(
    request: Request,
    payload: TotemFacialIdentifyRequest,
    ctx: TenantContext = Depends(require_roles(UserRole.TOTEM)),
    db: AsyncSession = Depends(get_db),
) -> TotemFacialIdentifyResponse:
    assert ctx.organization_id is not None
    org = (
        await db.execute(select(Organization).where(Organization.id == ctx.organization_id))
    ).scalar_one()

    user, confidence = await identify_user_face_1ton_for_totem(
        db,
        organization_id=org.id,
        totem_user_id=ctx.user_id,
        image_base64=payload.image_base64,
        ip_address=get_client_ip(request),
    )

    utc_now = now_utc()
    work_date, entries = await resolve_work_date_and_entries(
        db,
        organization_id=org.id,
        user_id=user.id,
        recorded_at_utc=utc_now,
        org_timezone=org.timezone,
    )
    sequence = await get_expected_punch_sequence(
        db,
        organization_id=org.id,
        user_id=user.id,
        work_date=work_date,
        org_timezone=org.timezone,
    )
    confirm_token = create_facial_confirmation_token(
        organization_id=org.id,
        totem_user_id=ctx.user_id,
        target_user_id=user.id,
        confidence=str(confidence),
    )
    return TotemFacialIdentifyResponse(
        user_id=user.id,
        full_name=user.full_name,
        employee_code=user.employee_code,
        facial_confidence=confidence,
        facial_confirmation_token=confirm_token,
        work_date=work_date,
        completed_entries=[e.entry_type for e in entries],
        next_expected_entry=determine_next_punch_type(entries, sequence),
        server_time_utc=utc_now,
        server_time_local=to_local_tz(utc_now, org.timezone),
        timezone=org.timezone,
    )


@router.post("/facial", response_model=TimeEntryResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit(settings.rate_limit_facial_punch)
async def punch_with_face(
    request: Request,
    payload: FacialPunchRequest,
    ctx: TenantContext = Depends(require_punch_actor),
    db: AsyncSession = Depends(get_db),
) -> TimeEntryResponse:
    assert ctx.organization_id is not None
    ip = get_client_ip(request)

    if ctx.role == UserRole.TOTEM:
        if payload.facial_confirmation_token:
            try:
                token_data = decode_facial_confirmation_token(payload.facial_confirmation_token)
                token_org_id = uuid.UUID(token_data["org_id"])
                token_totem_id = uuid.UUID(token_data["totem_id"])
                target_user_id = uuid.UUID(token_data["target_user_id"])
                confidence = Decimal(str(token_data["confidence"]))
            except (jwt.PyJWTError, ValueError, KeyError) as exc:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Confirmacao facial expirada ou invalida. Realize a leitura novamente.",
                ) from exc

            if token_org_id != ctx.organization_id or token_totem_id != ctx.user_id:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Token de confirmacao facial nao pertence a este terminal.",
                )
            if payload.expected_user_id is not None and payload.expected_user_id != target_user_id:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Confirmacao facial nao corresponde ao colaborador selecionado.",
                )

            target_user = (
                await db.execute(
                    select(User).where(
                        User.id == target_user_id,
                        User.organization_id == ctx.organization_id,
                        User.is_active.is_(True),
                        User.role != UserRole.TOTEM,
                    )
                )
            ).scalar_one_or_none()
            if target_user is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Colaborador nao encontrado ou inativo nesta organizacao.",
                )
        else:
            assert payload.image_base64 is not None
            target_user, confidence = await identify_user_face_1ton_for_totem(
                db,
                organization_id=ctx.organization_id,
                totem_user_id=ctx.user_id,
                image_base64=payload.image_base64,
                ip_address=ip,
            )
    else:
        if payload.facial_confirmation_token or payload.expected_user_id is not None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Somente dispositivos TOTEM podem usar token de confirmacao de terceiros.",
            )
        if not payload.image_base64:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Envie a captura facial em image_base64.",
            )
        target_user = (
            await db.execute(
                select(User).where(
                    User.id == ctx.user_id,
                    User.organization_id == ctx.organization_id,
                    User.is_active.is_(True),
                )
            )
        ).scalar_one()
        confidence = await verify_user_face_1to1(
            db,
            organization_id=ctx.organization_id,
            user=target_user,
            image_base64=payload.image_base64,
            actor_user_id=ctx.user_id,
            ip_address=ip,
        )

    device_fp = payload.device_fingerprint or request.headers.get("user-agent")
    entry, org, distance_meters = await register_time_entry(
        db,
        organization_id=ctx.organization_id,
        target_user=target_user,
        actor_user_id=ctx.user_id,
        auth_method=AuthMethod.FACIAL,
        latitude=payload.latitude,
        longitude=payload.longitude,
        geo_accuracy_meters=payload.geo_accuracy_meters,
        requested_entry_type=payload.entry_type,
        client_reported_at=payload.client_reported_at,
        ip_address=ip,
        device_fingerprint=device_fp,
        facial_confidence=confidence,
    )
    return TimeEntryResponse(
        **serialize_time_entry(entry, org_timezone=org.timezone, distance_meters=distance_meters)
    )


@router.get("/me", response_model=list[TimeEntryResponse])
async def list_my_punches(
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    ctx: TenantContext = Depends(require_tenant_user),
    db: AsyncSession = Depends(get_db),
) -> list[TimeEntryResponse]:
    assert ctx.organization_id is not None
    org_tz = (
        await db.execute(select(Organization.timezone).where(Organization.id == ctx.organization_id))
    ).scalar_one()

    stmt = select(TimeEntry).where(
        TimeEntry.organization_id == ctx.organization_id,
        TimeEntry.user_id == ctx.user_id,
    )
    if start_date is not None:
        stmt = stmt.where(TimeEntry.work_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(TimeEntry.work_date <= end_date)
    stmt = stmt.order_by(TimeEntry.recorded_at_utc.desc(), TimeEntry.nsr.desc())

    entries = (await db.execute(stmt)).scalars().all()
    return [
        TimeEntryResponse(**serialize_time_entry(e, org_timezone=org_tz))
        for e in entries
    ]


@router.get("", response_model=list[TimeEntryResponse])
async def list_org_punches(
    user_id: uuid.UUID | None = Query(default=None),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    is_within_geofence: bool | None = Query(default=None),
    auth_method: AuthMethod | None = Query(default=None),
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> list[TimeEntryResponse]:
    assert ctx.organization_id is not None
    org_tz = (
        await db.execute(select(Organization.timezone).where(Organization.id == ctx.organization_id))
    ).scalar_one()

    stmt = select(TimeEntry).where(TimeEntry.organization_id == ctx.organization_id)
    if user_id is not None:
        stmt = stmt.where(TimeEntry.user_id == user_id)
    if start_date is not None:
        stmt = stmt.where(TimeEntry.work_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(TimeEntry.work_date <= end_date)
    if is_within_geofence is not None:
        stmt = stmt.where(TimeEntry.is_within_geofence == is_within_geofence)
    if auth_method is not None:
        stmt = stmt.where(TimeEntry.auth_method == auth_method)
    stmt = stmt.order_by(TimeEntry.recorded_at_utc.desc(), TimeEntry.nsr.desc())

    entries = (await db.execute(stmt)).scalars().all()
    return [
        TimeEntryResponse(**serialize_time_entry(e, org_timezone=org_tz))
        for e in entries
    ]


@router.get("/integrity", response_model=ChainIntegrityResponse)
async def check_chain_integrity(
    organization_id: uuid.UUID | None = Query(default=None),
    ctx: TenantContext = Depends(require_org_admin),
    db: AsyncSession = Depends(get_db),
) -> ChainIntegrityResponse:
    if ctx.role == UserRole.ADM_MASTER:
        if organization_id is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="ADM_MASTER deve informar organization_id para verificar integridade.",
            )
        target_org_id = organization_id
    else:
        assert ctx.organization_id is not None
        target_org_id = ctx.organization_id

    total, is_valid, broken_nsr, details = await verify_organization_chain(
        db,
        organization_id=target_org_id,
    )
    return ChainIntegrityResponse(
        organization_id=target_org_id,
        total_entries=total,
        is_valid=is_valid,
        broken_at_nsr=broken_nsr,
        details=details,
    )

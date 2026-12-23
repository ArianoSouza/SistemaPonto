import hashlib
import math
import uuid
from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import compute_pin_lookup_hash, verify_secret
from app.core.timezone import now_utc, to_local_tz, work_date_from_utc
from app.models.audit import AuditLog
from app.models.enums import AuthMethod, PunchType, UserRole
from app.models.organization import Organization
from app.models.punch import TimeEntry
from app.models.user import User
from app.services.audit_service import record_audit_log

PUNCH_SEQUENCE: tuple[PunchType, ...] = (
    PunchType.ENTRADA,
    PunchType.SAIDA_INTERVALO,
    PunchType.RETORNO_INTERVALO,
    PunchType.SAIDA,
)
SHORT_SHIFT_PUNCH_SEQUENCE: tuple[PunchType, ...] = (
    PunchType.ENTRADA,
    PunchType.SAIDA,
)

GENESIS_HASH = "0" * 64
EARTH_RADIUS_METERS = 6_371_000.0
PUNCH_COOLDOWN_SECONDS = 120
CLOCK_SKEW_ALERT_SECONDS = 300
PIN_MAX_FAILED_ATTEMPTS = 5
PIN_LOCKOUT_WINDOW_MINUTES = 15
TOTEM_IDENTIFY_MAX_FAILED_ATTEMPTS = 10
NIGHT_SHIFT_LOOKBACK_HOURS = 16


# =============================================================================
# 1. Geofence (Haversine) e Cadeia Criptografica SHA-256
# =============================================================================


def haversine_distance_meters(
    lat1: Decimal,
    lng1: Decimal,
    lat2: Decimal,
    lng2: Decimal,
) -> Decimal:
    """Calcula a distancia entre duas coordenadas WGS84 em metros via formula de Haversine."""
    phi1 = math.radians(float(lat1))
    phi2 = math.radians(float(lat2))
    d_phi = math.radians(float(lat2 - lat1))
    d_lambda = math.radians(float(lng2 - lng1))

    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    meters = EARTH_RADIUS_METERS * c
    return Decimal(str(meters)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def compute_record_hash(
    *,
    previous_hash: str,
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
    entry_type: PunchType,
    recorded_at_utc: datetime,
    latitude: Decimal,
    longitude: Decimal,
) -> str:
    """
    Gera SHA-256 encadeado deterministico para garantia de integridade da tabela time_entries.
    Formato: previous_hash|organization_id|user_id|entry_type|recorded_at_utc_iso|lat|lng
    """
    lat_str = f"{Decimal(latitude):.7f}"
    lng_str = f"{Decimal(longitude):.7f}"
    ts_str = recorded_at_utc.isoformat()
    payload = f"{previous_hash}|{organization_id}|{user_id}|{entry_type.value}|{ts_str}|{lat_str}|{lng_str}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def evaluate_geofence(
    org: Organization,
    latitude: Decimal,
    longitude: Decimal,
) -> tuple[bool | None, Decimal | None]:
    if (
        org.geofence_lat is None
        or org.geofence_lng is None
        or org.geofence_radius_meters is None
    ):
        return None, None
    distance = haversine_distance_meters(
        org.geofence_lat,
        org.geofence_lng,
        latitude,
        longitude,
    )
    is_within = distance <= Decimal(org.geofence_radius_meters)
    return is_within, distance


# =============================================================================
# 2. Resolucao de Data de Referencia (Fuso Local + Virada Noturna) e Sequencia
# =============================================================================


async def resolve_work_date_and_entries(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
    recorded_at_utc: datetime,
    org_timezone: str,
) -> tuple[date, list[TimeEntry]]:
    """
    Determina o work_date no fuso da organizacao (padrao America/Sao_Paulo).
    Trata virada de turno noturno: se nao ha batidas hoje ainda, mas existe uma jornada
    em aberto de ontem (com ENTRADA dentro das ultimas 16h e sem SAIDA), vincula a ontem.
    """
    today_local = work_date_from_utc(recorded_at_utc, org_timezone)

    today_res = await db.execute(
        select(TimeEntry)
        .where(
            TimeEntry.organization_id == organization_id,
            TimeEntry.user_id == user_id,
            TimeEntry.work_date == today_local,
        )
        .order_by(TimeEntry.recorded_at_utc.asc(), TimeEntry.nsr.asc())
    )
    today_entries = list(today_res.scalars().all())
    if today_entries:
        return today_local, today_entries

    yesterday_local = today_local - timedelta(days=1)
    yest_res = await db.execute(
        select(TimeEntry)
        .where(
            TimeEntry.organization_id == organization_id,
            TimeEntry.user_id == user_id,
            TimeEntry.work_date == yesterday_local,
        )
        .order_by(TimeEntry.recorded_at_utc.asc(), TimeEntry.nsr.asc())
    )
    yest_entries = list(yest_res.scalars().all())
    if yest_entries:
        yest_types = {e.entry_type for e in yest_entries}
        first_entry_time = yest_entries[0].recorded_at_utc
        elapsed = recorded_at_utc - first_entry_time
        if (
            PunchType.ENTRADA in yest_types
            and PunchType.SAIDA not in yest_types
            and timedelta(0) <= elapsed <= timedelta(hours=NIGHT_SHIFT_LOOKBACK_HOURS)
        ):
            return yesterday_local, yest_entries

    return today_local, []


def determine_next_punch_type(
    existing_entries: list[TimeEntry],
    sequence: tuple[PunchType, ...] = PUNCH_SEQUENCE,
) -> PunchType | None:
    recorded_types = {e.entry_type for e in existing_entries}
    for punch_type in sequence:
        if punch_type not in recorded_types:
            return punch_type
    return None


async def get_expected_punch_sequence(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
    work_date: date,
    org_timezone: str,
) -> tuple[PunchType, ...]:
    """
    Retorna a sequencia esperada de batidas para o dia:
    - 2 batidas (ENTRADA -> SAIDA) quando a jornada do dia e dia util SEM intervalo
      (nem horario fixo nem intervalo flexivel, ex.: turno corrido de 4h).
    - 4 batidas (padrao) nos demais casos.
    """
    from app.services.schedule_service import get_active_schedule_for_date

    schedule = await get_active_schedule_for_date(
        db,
        organization_id=organization_id,
        user_id=user_id,
        on_date=work_date,
        tz_name=org_timezone,
    )
    if schedule is None:
        return PUNCH_SEQUENCE

    dow = (work_date.weekday() + 1) % 7
    sched_day = next((d for d in schedule.days if d.day_of_week == dow), None)
    if sched_day is None or not sched_day.is_workday:
        return PUNCH_SEQUENCE

    has_fixed_break = (
        sched_day.expected_break_start is not None
        and sched_day.expected_break_end is not None
    )
    has_flex_break = (
        sched_day.expected_break_minutes is not None
        and sched_day.expected_break_minutes > 0
    )
    if not has_fixed_break and not has_flex_break:
        return SHORT_SHIFT_PUNCH_SEQUENCE
    return PUNCH_SEQUENCE


# =============================================================================
# 3. Verificacao de PIN (Argon2id + Lockout Stateless) e Identificacao Totem
# =============================================================================


async def _check_and_record_pin_verification(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user: User,
    raw_pin: str,
    actor_user_id: uuid.UUID,
    ip_address: str | None,
    current_time_utc: datetime,
) -> None:
    """
    Valida PIN Argon2id com bloqueio temporario stateless baseado em audit_logs
    (5 tentativas incorretas em 15 minutos -> 429 Too Many Requests).
    """
    window_start = current_time_utc - timedelta(minutes=PIN_LOCKOUT_WINDOW_MINUTES)

    # Conta falhas recentes desde o ultimo sucesso (ou dentro da janela de 15 min)
    last_success_res = await db.execute(
        select(func.max(AuditLog.created_at)).where(
            AuditLog.organization_id == organization_id,
            AuditLog.entity_type == "user",
            AuditLog.entity_id == user.id,
            AuditLog.action == "PIN_AUTH_SUCCESS",
            AuditLog.created_at >= window_start,
        )
    )
    last_success_at = last_success_res.scalar_one_or_none()
    effective_since = max(window_start, last_success_at) if last_success_at else window_start

    failed_count_res = await db.execute(
        select(func.count(AuditLog.id)).where(
            AuditLog.organization_id == organization_id,
            AuditLog.entity_type == "user",
            AuditLog.entity_id == user.id,
            AuditLog.action == "PIN_AUTH_FAILED",
            AuditLog.created_at >= effective_since,
        )
    )
    failed_attempts = failed_count_res.scalar_one()

    if failed_attempts >= PIN_MAX_FAILED_ATTEMPTS:
        await record_audit_log(
            db,
            action="PIN_LOCKOUT_BLOCKED",
            entity_type="user",
            organization_id=organization_id,
            actor_user_id=actor_user_id,
            entity_id=user.id,
            new_values={"failed_attempts": failed_attempts},
            ip_address=ip_address,
        )
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"PIN bloqueado temporariamente apos {PIN_MAX_FAILED_ATTEMPTS} tentativas incorretas. "
                f"Aguarde {PIN_LOCKOUT_WINDOW_MINUTES} minutos."
            ),
        )

    if not user.pin_hash or not verify_secret(raw_pin, user.pin_hash):
        new_count = failed_attempts + 1
        await record_audit_log(
            db,
            action="PIN_AUTH_FAILED",
            entity_type="user",
            organization_id=organization_id,
            actor_user_id=actor_user_id,
            entity_id=user.id,
            new_values={"attempt_number": new_count},
            ip_address=ip_address,
        )
        if new_count >= PIN_MAX_FAILED_ATTEMPTS:
            await record_audit_log(
                db,
                action="PIN_LOCKOUT_TRIGGERED",
                entity_type="user",
                organization_id=organization_id,
                actor_user_id=actor_user_id,
                entity_id=user.id,
                new_values={"failed_attempts": new_count},
                ip_address=ip_address,
            )
        await db.commit()
        if new_count >= PIN_MAX_FAILED_ATTEMPTS:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=(
                    f"PIN bloqueado temporariamente apos {PIN_MAX_FAILED_ATTEMPTS} tentativas incorretas. "
                    f"Aguarde {PIN_LOCKOUT_WINDOW_MINUTES} minutos."
                ),
            )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="PIN invalido.",
        )

    await record_audit_log(
        db,
        action="PIN_AUTH_SUCCESS",
        entity_type="user",
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        entity_id=user.id,
        ip_address=ip_address,
    )


async def identify_user_by_pin_for_totem(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    totem_user_id: uuid.UUID,
    raw_pin: str,
    ip_address: str | None = None,
) -> User:
    """
    Identifica um colaborador ativo da organizacao exclusivamente pelo PIN de 6 digitos.
    - Usa pin_lookup_hash (HMAC-SHA256) em O(1) + confirmacao criptografica Argon2id.
    - Faz backfill transparente caso algum usuario antigo tenha pin_hash sem pin_lookup_hash.
    - Bloqueia temporariamente o dispositivo TOTEM apos excesso de PINs invalidos (anti-enumeracao).
    """
    current_time = now_utc()
    window_start = current_time - timedelta(minutes=PIN_LOCKOUT_WINDOW_MINUTES)

    last_ok_res = await db.execute(
        select(func.max(AuditLog.created_at)).where(
            AuditLog.organization_id == organization_id,
            AuditLog.actor_user_id == totem_user_id,
            AuditLog.action == "TOTEM_PIN_IDENTIFY_SUCCESS",
            AuditLog.created_at >= window_start,
        )
    )
    last_ok = last_ok_res.scalar_one_or_none()
    since = max(window_start, last_ok) if last_ok else window_start

    failed_count = (
        await db.execute(
            select(func.count(AuditLog.id)).where(
                AuditLog.organization_id == organization_id,
                AuditLog.actor_user_id == totem_user_id,
                AuditLog.action == "TOTEM_PIN_IDENTIFY_FAILED",
                AuditLog.created_at >= since,
            )
        )
    ).scalar_one()

    if failed_count >= TOTEM_IDENTIFY_MAX_FAILED_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"Totem bloqueado temporariamente apos {TOTEM_IDENTIFY_MAX_FAILED_ATTEMPTS} "
                f"tentativas invalidas. Aguarde {PIN_LOCKOUT_WINDOW_MINUTES} minutos."
            ),
        )

    lookup_hash = compute_pin_lookup_hash(organization_id, raw_pin)
    res = await db.execute(
        select(User).where(
            User.organization_id == organization_id,
            User.pin_lookup_hash == lookup_hash,
            User.role != UserRole.TOTEM,
            User.is_active.is_(True),
        )
    )
    candidate = res.scalar_one_or_none()

    # Fallback/backfill transparente para usuarios criados antes da migracao 0003
    if candidate is None:
        legacy_res = await db.execute(
            select(User).where(
                User.organization_id == organization_id,
                User.pin_lookup_hash.is_(None),
                User.pin_hash.is_not(None),
                User.role != UserRole.TOTEM,
                User.is_active.is_(True),
            )
        )
        for legacy_user in legacy_res.scalars().all():
            if verify_secret(raw_pin, legacy_user.pin_hash):
                legacy_user.pin_lookup_hash = lookup_hash
                candidate = legacy_user
                break

    if candidate is None or not verify_secret(raw_pin, candidate.pin_hash):
        await record_audit_log(
            db,
            action="TOTEM_PIN_IDENTIFY_FAILED",
            entity_type="user",
            organization_id=organization_id,
            actor_user_id=totem_user_id,
            new_values={"attempt_number": failed_count + 1},
            ip_address=ip_address,
        )
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="PIN nao encontrado ou invalido nesta organizacao.",
        )

    await record_audit_log(
        db,
        action="TOTEM_PIN_IDENTIFY_SUCCESS",
        entity_type="user",
        organization_id=organization_id,
        actor_user_id=totem_user_id,
        entity_id=candidate.id,
        ip_address=ip_address,
    )
    await db.commit()
    return candidate


async def resolve_target_user_for_pin_punch(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_role: UserRole,
    employee_code: str | None,
    employee_email: str | None,
    raw_pin: str | None = None,
    expected_user_id: uuid.UUID | None = None,
    ip_address: str | None = None,
) -> User:
    is_kiosk_lookup = bool(employee_code or employee_email)

    if actor_role == UserRole.TOTEM:
        if is_kiosk_lookup:
            stmt = select(User).where(
                User.organization_id == organization_id,
                User.role != UserRole.TOTEM,
            )
            if employee_code:
                stmt = stmt.where(User.employee_code == employee_code.strip())
            elif employee_email:
                stmt = stmt.where(User.email == employee_email.strip().lower())
            result = await db.execute(stmt)
            target = result.scalar_one_or_none()
            if target is None or not target.is_active:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Colaborador nao encontrado ou inativo nesta organizacao.",
                )
        elif raw_pin:
            target = await identify_user_by_pin_for_totem(
                db,
                organization_id=organization_id,
                totem_user_id=actor_user_id,
                raw_pin=raw_pin,
                ip_address=ip_address,
            )
        else:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="No Modo Totem, informe o PIN ou a matricula do colaborador.",
            )

        if expected_user_id is not None and target.id != expected_user_id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="O PIN informado nao corresponde ao colaborador confirmado.",
            )
        return target

    if is_kiosk_lookup or expected_user_id is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Somente dispositivos autenticados com perfil TOTEM podem registrar ponto de terceiros.",
        )

    result = await db.execute(
        select(User).where(
            User.id == actor_user_id,
            User.organization_id == organization_id,
        )
    )
    target = result.scalar_one_or_none()
    if target is None or not target.is_active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuario nao encontrado.")
    return target


# =============================================================================
# 4. Motor Central de Registro de Ponto (Append-Only / Imutavel)
# =============================================================================


async def register_time_entry(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    target_user: User,
    actor_user_id: uuid.UUID,
    auth_method: AuthMethod,
    latitude: Decimal,
    longitude: Decimal,
    geo_accuracy_meters: Decimal | None = None,
    requested_entry_type: PunchType | None = None,
    client_reported_at: datetime | None = None,
    ip_address: str | None = None,
    device_fingerprint: str | None = None,
    facial_confidence: Decimal | None = None,
    evidence_photo_key: str | None = None,
    recorded_at_utc_override: datetime | None = None,
    pin_for_verification: str | None = None,
) -> tuple[TimeEntry, Organization, Decimal | None]:
    """
    Motor central de registro de ponto (reutilizado por PIN na Fase 3 e Facial na Fase 4).
    - Relogio autoritativo do servidor em UTC (recorded_at_utc_override apenas para testes controlados).
    - Validacao de geofence (Haversine).
    - Validacao de sequencia das 4 marcacoes e cooldown anti-duplicidade.
    - Lock por organizacao para NSR estritamente sequencial e hash SHA-256 encadeado.
    """
    # Lock pessimista na organizacao garante NSR monotono e cadeia SHA-256 sem race condition
    org_res = await db.execute(
        select(Organization)
        .where(Organization.id == organization_id)
        .with_for_update()
    )
    org = org_res.scalar_one_or_none()
    if org is None or not org.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Organizacao inativa ou inexistente.",
        )

    recorded_at_utc = recorded_at_utc_override or now_utc()

    if auth_method == AuthMethod.PIN:
        if not org.allow_pin_fallback:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Registro por PIN esta desabilitado para esta organizacao.",
            )
        assert pin_for_verification is not None
        await _check_and_record_pin_verification(
            db,
            organization_id=org.id,
            user=target_user,
            raw_pin=pin_for_verification,
            actor_user_id=actor_user_id,
            ip_address=ip_address,
            current_time_utc=recorded_at_utc,
        )

    # Cooldown anti-duplicidade (verifica ultima batida do colaborador)
    last_user_entry_res = await db.execute(
        select(TimeEntry)
        .where(
            TimeEntry.organization_id == org.id,
            TimeEntry.user_id == target_user.id,
        )
        .order_by(TimeEntry.recorded_at_utc.desc(), TimeEntry.nsr.desc())
        .limit(1)
    )
    last_user_entry = last_user_entry_res.scalar_one_or_none()
    if last_user_entry is not None:
        delta_seconds = abs((recorded_at_utc - last_user_entry.recorded_at_utc).total_seconds())
        if delta_seconds < PUNCH_COOLDOWN_SECONDS:
            remaining = int(math.ceil(PUNCH_COOLDOWN_SECONDS - delta_seconds))
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Batida duplicada bloqueada. Aguarde {remaining}s antes de registrar novo ponto.",
            )

    # Resolve work_date (fuso local + virada noturna) e proxima marcacao esperada
    work_date, day_entries = await resolve_work_date_and_entries(
        db,
        organization_id=org.id,
        user_id=target_user.id,
        recorded_at_utc=recorded_at_utc,
        org_timezone=org.timezone,
    )
    punch_sequence = await get_expected_punch_sequence(
        db,
        organization_id=org.id,
        user_id=target_user.id,
        work_date=work_date,
        org_timezone=org.timezone,
    )
    expected_next = determine_next_punch_type(day_entries, punch_sequence)
    if expected_next is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Todas as {len(punch_sequence)} marcacoes da jornada deste dia ja foram registradas.",
        )

    if requested_entry_type is not None:
        recorded_types = {e.entry_type for e in day_entries}
        if requested_entry_type in recorded_types:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Marcacao {requested_entry_type.value} ja registrada para {work_date}.",
            )
        if requested_entry_type != expected_next:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"Sequencia invalida: esperada marcacao {expected_next.value}, "
                    f"recebida {requested_entry_type.value}."
                ),
            )
        entry_type = requested_entry_type
    else:
        entry_type = expected_next

    # Validacao Haversine de geofence
    is_within_geofence, distance_meters = evaluate_geofence(org, latitude, longitude)
    if is_within_geofence is False:
        if org.geofence_enforce:
            await record_audit_log(
                db,
                action="PUNCH_GEOFENCE_BLOCKED",
                entity_type="user",
                organization_id=org.id,
                actor_user_id=actor_user_id,
                entity_id=target_user.id,
                new_values={
                    "latitude": str(latitude),
                    "longitude": str(longitude),
                    "distance_meters": str(distance_meters),
                    "allowed_radius_meters": org.geofence_radius_meters,
                },
                ip_address=ip_address,
            )
            await db.commit()
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=(
                    f"Fora da area permitida (distancia: {distance_meters}m, "
                    f"raio maximo: {org.geofence_radius_meters}m)."
                ),
            )
        await record_audit_log(
            db,
            action="PUNCH_GEOFENCE_ALERT",
            entity_type="user",
            organization_id=org.id,
            actor_user_id=actor_user_id,
            entity_id=target_user.id,
            new_values={
                "latitude": str(latitude),
                "longitude": str(longitude),
                "distance_meters": str(distance_meters),
                "allowed_radius_meters": org.geofence_radius_meters,
            },
            ip_address=ip_address,
        )

    # Detecta divergencia significativa de relogio do cliente (auditoria anti-fraude)
    if client_reported_at is not None:
        client_utc = (
            client_reported_at
            if client_reported_at.tzinfo is not None
            else client_reported_at.replace(tzinfo=recorded_at_utc.tzinfo)
        )
        skew_seconds = abs((recorded_at_utc - client_utc).total_seconds())
        if skew_seconds > CLOCK_SKEW_ALERT_SECONDS:
            await record_audit_log(
                db,
                action="PUNCH_CLOCK_SKEW_DETECTED",
                entity_type="user",
                organization_id=org.id,
                actor_user_id=actor_user_id,
                entity_id=target_user.id,
                new_values={
                    "server_utc": recorded_at_utc.isoformat(),
                    "client_reported_at": client_utc.isoformat(),
                    "skew_seconds": int(skew_seconds),
                },
                ip_address=ip_address,
            )

    # Ultimo NSR e record_hash da organizacao para encadeamento SHA-256
    last_org_entry_res = await db.execute(
        select(TimeEntry.nsr, TimeEntry.record_hash)
        .where(TimeEntry.organization_id == org.id)
        .order_by(TimeEntry.nsr.desc())
        .limit(1)
    )
    last_org_row = last_org_entry_res.first()
    if last_org_row is None:
        next_nsr = 1
        previous_hash = GENESIS_HASH
    else:
        next_nsr = int(last_org_row[0]) + 1
        previous_hash = str(last_org_row[1])

    record_hash = compute_record_hash(
        previous_hash=previous_hash,
        organization_id=org.id,
        user_id=target_user.id,
        entry_type=entry_type,
        recorded_at_utc=recorded_at_utc,
        latitude=latitude,
        longitude=longitude,
    )

    entry = TimeEntry(
        nsr=next_nsr,
        organization_id=org.id,
        user_id=target_user.id,
        work_date=work_date,
        entry_type=entry_type,
        recorded_at_utc=recorded_at_utc,
        client_reported_at=client_reported_at,
        auth_method=auth_method,
        facial_confidence=facial_confidence,
        latitude=latitude,
        longitude=longitude,
        geo_accuracy_meters=geo_accuracy_meters,
        is_within_geofence=is_within_geofence,
        ip_address=ip_address,
        device_fingerprint=device_fingerprint,
        evidence_photo_key=evidence_photo_key,
        previous_hash=previous_hash,
        record_hash=record_hash,
    )
    db.add(entry)
    await db.flush()

    await record_audit_log(
        db,
        action="TIME_ENTRY_RECORDED",
        entity_type="time_entry",
        organization_id=org.id,
        actor_user_id=actor_user_id,
        entity_id=entry.id,
        new_values={
            "nsr": entry.nsr,
            "user_id": str(target_user.id),
            "work_date": entry.work_date.isoformat(),
            "entry_type": entry.entry_type.value,
            "auth_method": entry.auth_method.value,
            "is_within_geofence": entry.is_within_geofence,
        },
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(entry)

    # Atualiza resumo diario e publica evento em tempo real para o Dashboard da organizacao
    from app.services.calculation_service import recalculate_daily_summary
    from app.services.realtime_service import realtime_broadcaster

    await recalculate_daily_summary(
        db,
        organization_id=org.id,
        user_id=target_user.id,
        work_date=work_date,
        org_timezone=org.timezone,
        commit=True,
    )
    await realtime_broadcaster.publish(
        org.id,
        "punch_recorded",
        {
            "entry_id": str(entry.id),
            "nsr": entry.nsr,
            "user_id": str(target_user.id),
            "user_name": target_user.full_name,
            "work_date": entry.work_date.isoformat(),
            "entry_type": entry.entry_type.value,
            "recorded_at_local": to_local_tz(entry.recorded_at_utc, org.timezone).isoformat(),
            "auth_method": entry.auth_method.value,
            "is_within_geofence": entry.is_within_geofence,
        },
    )
    return entry, org, distance_meters


# =============================================================================
# 5. Auditoria de Integridade da Cadeia NSR + SHA-256
# =============================================================================


async def verify_organization_chain(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
) -> tuple[int, bool, int | None, str]:
    """Recalcula e verifica toda a cadeia NSR + SHA-256 de time_entries de uma organizacao."""
    result = await db.execute(
        select(TimeEntry)
        .where(TimeEntry.organization_id == organization_id)
        .order_by(TimeEntry.nsr.asc())
    )
    entries = list(result.scalars().all())
    if not entries:
        return 0, True, None, "Nenhum registro encontrado para verificacao."

    expected_prev_hash = GENESIS_HASH
    expected_nsr = 1
    for entry in entries:
        if entry.nsr != expected_nsr:
            return (
                len(entries),
                False,
                entry.nsr,
                f"Quebra de sequencia NSR: esperado {expected_nsr}, encontrado {entry.nsr}.",
            )
        if entry.previous_hash != expected_prev_hash:
            return (
                len(entries),
                False,
                entry.nsr,
                f"previous_hash divergente no NSR {entry.nsr}.",
            )
        recalculated = compute_record_hash(
            previous_hash=entry.previous_hash,
            organization_id=entry.organization_id,
            user_id=entry.user_id,
            entry_type=entry.entry_type,
            recorded_at_utc=entry.recorded_at_utc,
            latitude=entry.latitude,
            longitude=entry.longitude,
        )
        if recalculated != entry.record_hash:
            return (
                len(entries),
                False,
                entry.nsr,
                f"record_hash invalido no NSR {entry.nsr} (possivel adulteracao).",
            )
        expected_prev_hash = entry.record_hash
        expected_nsr += 1

    return len(entries), True, None, "Cadeia NSR e hashes SHA-256 100% integros."


def serialize_time_entry(
    entry: TimeEntry,
    *,
    org_timezone: str,
    distance_meters: Decimal | None = None,
) -> dict:
    return {
        "id": entry.id,
        "nsr": entry.nsr,
        "organization_id": entry.organization_id,
        "user_id": entry.user_id,
        "work_date": entry.work_date,
        "entry_type": entry.entry_type,
        "recorded_at_utc": entry.recorded_at_utc,
        "recorded_at_local": to_local_tz(entry.recorded_at_utc, org_timezone),
        "client_reported_at": entry.client_reported_at,
        "auth_method": entry.auth_method,
        "facial_confidence": entry.facial_confidence,
        "latitude": entry.latitude,
        "longitude": entry.longitude,
        "geo_accuracy_meters": entry.geo_accuracy_meters,
        "is_within_geofence": entry.is_within_geofence,
        "distance_meters": distance_meters,
        "record_hash": entry.record_hash,
        "previous_hash": entry.previous_hash,
    }

import re
import uuid
from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from app.models.enums import AuthMethod, PunchType

PIN_REGEX = re.compile(r"^\d{6}$")


class PinPunchRequest(BaseModel):
    pin: str = Field(description="PIN numerico de 6 digitos")
    latitude: Decimal = Field(ge=Decimal("-90"), le=Decimal("90"))
    longitude: Decimal = Field(ge=Decimal("-180"), le=Decimal("180"))
    geo_accuracy_meters: Decimal | None = Field(default=None, ge=Decimal("0"))
    entry_type: PunchType | None = Field(
        default=None,
        description="Opcional: se omitido, usa automaticamente a proxima marcacao esperada do dia.",
    )
    client_reported_at: datetime | None = Field(
        default=None,
        description="Apenas informativo para auditoria de divergencia; nunca usado como horario oficial.",
    )
    device_fingerprint: str | None = Field(default=None, max_length=512)
    # Campos opcionais para Modo Totem/Quiosque (quando autenticado como TOTEM da organizacao)
    employee_code: str | None = Field(default=None, min_length=1, max_length=64)
    employee_email: EmailStr | None = None
    expected_user_id: uuid.UUID | None = Field(
        default=None,
        description="Opcional: ID do usuario exibido na tela de confirmacao do Totem.",
    )

    @field_validator("pin")
    @classmethod
    def check_pin(cls, value: str) -> str:
        if not PIN_REGEX.match(value):
            raise ValueError("PIN deve conter exatamente 6 digitos numericos.")
        return value


class TimeEntryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    nsr: int
    organization_id: uuid.UUID
    user_id: uuid.UUID
    work_date: date
    entry_type: PunchType
    recorded_at_utc: datetime
    recorded_at_local: datetime
    client_reported_at: datetime | None
    auth_method: AuthMethod
    facial_confidence: Decimal | None
    latitude: Decimal
    longitude: Decimal
    geo_accuracy_meters: Decimal | None
    is_within_geofence: bool | None
    distance_meters: Decimal | None = None
    record_hash: str
    previous_hash: str


class NextPunchResponse(BaseModel):
    user_id: uuid.UUID
    work_date: date
    completed_entries: list[PunchType]
    next_expected_entry: PunchType | None
    server_time_utc: datetime
    server_time_local: datetime
    timezone: str


class TotemIdentifyRequest(BaseModel):
    pin: str = Field(description="PIN numerico de 6 digitos")

    @field_validator("pin")
    @classmethod
    def check_pin(cls, value: str) -> str:
        if not PIN_REGEX.match(value):
            raise ValueError("PIN deve conter exatamente 6 digitos numericos.")
        return value


class TotemIdentifyResponse(BaseModel):
    user_id: uuid.UUID
    full_name: str
    employee_code: str | None
    work_date: date
    completed_entries: list[PunchType]
    next_expected_entry: PunchType | None
    server_time_utc: datetime
    server_time_local: datetime
    timezone: str


class ChainIntegrityResponse(BaseModel):
    organization_id: uuid.UUID
    total_entries: int
    is_valid: bool
    broken_at_nsr: int | None = None
    details: str

import uuid
from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, Field, model_validator

from app.models.enums import PunchType


class BiometricStatusResponse(BaseModel):
    provider: str
    model_version: str
    match_threshold: float


class UserBiometricStatusResponse(BaseModel):
    user_id: uuid.UUID
    has_consent: bool
    biometric_consent_at: datetime | None
    enrolled_embeddings_count: int
    active_model_version: str | None
    current_model_version: str
    is_enrolled: bool
    needs_reenrollment: bool


class FaceEnrollRequest(BaseModel):
    images_base64: list[str] = Field(
        min_length=3,
        max_length=5,
        description="Lista com 3 capturas faciais (frente, esquerda e direita) em base64.",
    )
    record_consent: bool = Field(
        default=False,
        description="Quando true, registra tambem o aceite de consentimento LGPD no ato do cadastro.",
    )


class FaceEnrollResponse(BaseModel):
    user_id: uuid.UUID
    enrolled_count: int
    model_version: str
    min_consistency_score: Decimal
    biometric_consent_at: datetime


class TotemFacialIdentifyRequest(BaseModel):
    image_base64: str = Field(min_length=4, description="Frame facial capturado em base64.")


class TotemFacialIdentifyResponse(BaseModel):
    user_id: uuid.UUID
    full_name: str
    employee_code: str | None
    facial_confidence: Decimal
    facial_confirmation_token: str
    work_date: date
    completed_entries: list[PunchType]
    next_expected_entry: PunchType | None
    server_time_utc: datetime
    server_time_local: datetime
    timezone: str


class FacialPunchRequest(BaseModel):
    image_base64: str | None = Field(
        default=None,
        description="Frame facial em base64 (obrigatorio no modo Individual; opcional no Totem se usar token de confirmacao).",
    )
    facial_confirmation_token: str | None = Field(
        default=None,
        description="Token assinado retornado por /punches/totem/identify-facial (usado na tela de confirmacao do Totem).",
    )
    expected_user_id: uuid.UUID | None = Field(
        default=None,
        description="ID do colaborador exibido na tela de confirmacao do Totem.",
    )
    latitude: Decimal = Field(ge=Decimal("-90"), le=Decimal("90"))
    longitude: Decimal = Field(ge=Decimal("-180"), le=Decimal("180"))
    geo_accuracy_meters: Decimal | None = Field(default=None, ge=Decimal("0"))
    entry_type: PunchType | None = None
    client_reported_at: datetime | None = None
    device_fingerprint: str | None = Field(default=None, max_length=512)

    @model_validator(mode="after")
    def validate_source(self) -> "FacialPunchRequest":
        if not self.image_base64 and not self.facial_confirmation_token:
            raise ValueError(
                "Informe image_base64 (modo individual) ou facial_confirmation_token (modo Totem)."
            )
        return self

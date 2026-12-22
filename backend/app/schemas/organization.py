import uuid
from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


def _validate_timezone(value: str | None) -> str | None:
    if value is None:
        return None
    try:
        ZoneInfo(value)
    except ZoneInfoNotFoundError as exc:
        raise ValueError(f"Fuso horario invalido: {value}") from exc
    return value


class OrganizationCreate(BaseModel):
    name: str = Field(min_length=2, max_length=200)
    cnpj_or_doc: str = Field(min_length=5, max_length=32)
    timezone: str = Field(default="America/Sao_Paulo", max_length=64)
    geofence_lat: Decimal | None = Field(default=None, ge=Decimal("-90"), le=Decimal("90"))
    geofence_lng: Decimal | None = Field(default=None, ge=Decimal("-180"), le=Decimal("180"))
    geofence_radius_meters: int | None = Field(default=None, ge=10, le=50000)
    geofence_enforce: bool = False
    allow_pin_fallback: bool = True

    @field_validator("timezone")
    @classmethod
    def check_timezone(cls, v: str) -> str:
        return _validate_timezone(v) or "America/Sao_Paulo"

    @model_validator(mode="after")
    def check_geofence_completeness(self) -> "OrganizationCreate":
        geo_fields = [self.geofence_lat, self.geofence_lng, self.geofence_radius_meters]
        if any(f is not None for f in geo_fields) and not all(f is not None for f in geo_fields):
            raise ValueError(
                "Para configurar geofence, informe latitude, longitude e raio em metros."
            )
        if self.geofence_enforce and not all(f is not None for f in geo_fields):
            raise ValueError(
                "geofence_enforce=true exige latitude, longitude e raio configurados."
            )
        return self


class OrganizationUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=200)
    timezone: str | None = Field(default=None, max_length=64)
    geofence_lat: Decimal | None = Field(default=None, ge=Decimal("-90"), le=Decimal("90"))
    geofence_lng: Decimal | None = Field(default=None, ge=Decimal("-180"), le=Decimal("180"))
    geofence_radius_meters: int | None = Field(default=None, ge=10, le=50000)
    geofence_enforce: bool | None = None
    allow_pin_fallback: bool | None = None

    @field_validator("timezone")
    @classmethod
    def check_timezone(cls, v: str | None) -> str | None:
        return _validate_timezone(v)


class OrganizationMasterUpdate(OrganizationUpdate):
    cnpj_or_doc: str | None = Field(default=None, min_length=5, max_length=32)
    is_active: bool | None = None


class OrganizationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    cnpj_or_doc: str
    timezone: str
    geofence_lat: Decimal | None
    geofence_lng: Decimal | None
    geofence_radius_meters: int | None
    geofence_enforce: bool
    allow_pin_fallback: bool
    is_active: bool
    created_at: datetime
    updated_at: datetime

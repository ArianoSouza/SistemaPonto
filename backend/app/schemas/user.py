import re
import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from app.models.enums import UserRole

PIN_REGEX = re.compile(r"^\d{6}$")


def _validate_pin(value: str | None) -> str | None:
    if value is None:
        return None
    if not PIN_REGEX.match(value):
        raise ValueError("PIN deve conter exatamente 6 digitos numericos.")
    return value


class UserCreate(BaseModel):
    full_name: str = Field(min_length=2, max_length=200)
    email: EmailStr
    employee_code: str | None = Field(default=None, min_length=1, max_length=64)
    password: str = Field(min_length=8, max_length=128)
    pin: str | None = Field(default=None, description="PIN numerico de 6 digitos")
    role: UserRole = UserRole.FUNCIONARIO

    @field_validator("pin")
    @classmethod
    def check_pin(cls, v: str | None) -> str | None:
        return _validate_pin(v)

    @field_validator("role")
    @classmethod
    def check_org_role(cls, v: UserRole) -> UserRole:
        if v == UserRole.ADM_MASTER:
            raise ValueError("Nao e permitido criar ADM_MASTER por esta rota.")
        return v


class OrgAdminCreate(BaseModel):
    full_name: str = Field(min_length=2, max_length=200)
    email: EmailStr
    employee_code: str | None = Field(default=None, min_length=1, max_length=64)
    password: str = Field(min_length=8, max_length=128)
    pin: str | None = Field(default=None, description="PIN numerico de 6 digitos")

    @field_validator("pin")
    @classmethod
    def check_pin(cls, v: str | None) -> str | None:
        return _validate_pin(v)


class UserUpdate(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=200)
    email: EmailStr | None = None
    employee_code: str | None = Field(default=None, min_length=1, max_length=64)
    password: str | None = Field(default=None, min_length=8, max_length=128)
    pin: str | None = Field(default=None, description="Novo PIN numerico de 6 digitos")
    role: UserRole | None = None
    is_active: bool | None = None

    @field_validator("pin")
    @classmethod
    def check_pin(cls, v: str | None) -> str | None:
        return _validate_pin(v)

    @field_validator("role")
    @classmethod
    def check_org_role(cls, v: UserRole | None) -> UserRole | None:
        if v == UserRole.ADM_MASTER:
            raise ValueError("Nao e permitido promover usuario para ADM_MASTER.")
        return v


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organization_id: uuid.UUID | None
    full_name: str
    email: EmailStr
    employee_code: str | None
    role: UserRole
    is_active: bool
    has_pin: bool
    has_biometrics: bool = False
    biometric_consent_at: datetime | None
    created_at: datetime
    updated_at: datetime

    @classmethod
    def from_orm_user(cls, user, *, has_biometrics: bool = False) -> "UserResponse":
        return cls(
            id=user.id,
            organization_id=user.organization_id,
            full_name=user.full_name,
            email=user.email,
            employee_code=user.employee_code,
            role=user.role,
            is_active=user.is_active,
            has_pin=bool(user.pin_hash),
            has_biometrics=has_biometrics,
            biometric_consent_at=user.biometric_consent_at,
            created_at=user.created_at,
            updated_at=user.updated_at,
        )

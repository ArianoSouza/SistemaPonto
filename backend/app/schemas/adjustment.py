import uuid
from datetime import date, datetime, time
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.enums import AdjustmentAction, PunchType


class TimeEntryAdjustmentCreate(BaseModel):
    user_id: uuid.UUID
    work_date: date
    entry_type: PunchType
    action: AdjustmentAction
    original_entry_id: uuid.UUID | None = None
    adjusted_timestamp_utc: datetime | None = None
    adjusted_time_local: time | None = Field(
        default=None,
        description="Horario local no fuso da organizacao (ex: 17:05:00). Alternativa pratica a adjusted_timestamp_utc.",
    )
    is_next_day_local: bool = Field(
        default=False,
        description="Marque true se adjusted_time_local ocorre apos a meia-noite (turno noturno).",
    )
    reason: str = Field(min_length=5, max_length=1000)

    @model_validator(mode="after")
    def validate_adjustment_fields(self) -> "TimeEntryAdjustmentCreate":
        if self.action in (AdjustmentAction.OVERRIDE_TIME, AdjustmentAction.DISREGARD):
            if self.original_entry_id is None:
                raise ValueError(
                    f"Acao {self.action.value} exige informar original_entry_id."
                )
        if self.action in (AdjustmentAction.ADD_MISSING, AdjustmentAction.OVERRIDE_TIME):
            if self.adjusted_timestamp_utc is None and self.adjusted_time_local is None:
                raise ValueError(
                    f"Acao {self.action.value} exige informar adjusted_timestamp_utc ou adjusted_time_local."
                )
        return self


class TimeEntryAdjustmentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organization_id: uuid.UUID
    original_entry_id: uuid.UUID | None
    user_id: uuid.UUID
    user_name: str | None = None
    work_date: date
    entry_type: PunchType
    adjusted_timestamp_utc: datetime | None
    adjusted_time_local: datetime | None = None
    action: AdjustmentAction
    reason: str
    approved_by_user_id: uuid.UUID
    approved_by_name: str | None = None
    created_at: datetime


class AuditLogResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organization_id: uuid.UUID | None
    actor_user_id: uuid.UUID | None
    action: str
    entity_type: str
    entity_id: uuid.UUID | None
    old_values: dict[str, Any] | None
    new_values: dict[str, Any] | None
    ip_address: str | None
    created_at: datetime


class MasterMetricsResponse(BaseModel):
    database_status: str
    total_organizations: int
    active_organizations: int
    total_users: int
    total_time_entries: int
    total_adjustments: int
    recent_security_alerts: int
    server_time_utc: datetime
    server_time_local: datetime

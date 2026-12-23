import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.enums import DailySummaryStatus

AbsenceType = Literal[
    "ATESTADO",
    "FERIAS",
    "FOLGA_COMPENSATORIA",
    "LICENCA",
    "ABONO_GESTOR",
]


class HolidayCreate(BaseModel):
    holiday_date: date
    name: str = Field(min_length=2, max_length=150)
    is_recurring_yearly: bool = False


class HolidayResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organization_id: uuid.UUID
    holiday_date: date
    name: str
    is_recurring_yearly: bool
    created_at: datetime


class JustifiedAbsenceCreate(BaseModel):
    user_id: uuid.UUID
    start_date: date
    end_date: date
    absence_type: AbsenceType
    reason: str = Field(min_length=5, max_length=1000)

    @model_validator(mode="after")
    def validate_dates(self) -> "JustifiedAbsenceCreate":
        if self.end_date < self.start_date:
            raise ValueError("end_date nao pode ser anterior a start_date.")
        if (self.end_date - self.start_date).days > 60:
            raise ValueError("Periodo maximo por lancamento de abono/ferias e de 60 dias.")
        return self


class JustifiedAbsenceResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organization_id: uuid.UUID
    user_id: uuid.UUID
    user_name: str | None = None
    start_date: date
    end_date: date
    absence_type: str
    reason: str
    approved_by_user_id: uuid.UUID
    approved_by_name: str | None = None
    created_at: datetime


class PayrollPeriodLockCreate(BaseModel):
    year: int = Field(ge=2000, le=2100)
    month: int = Field(ge=1, le=12)
    notes: str | None = Field(default=None, max_length=500)


class PayrollPeriodLockResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organization_id: uuid.UUID
    year: int
    month: int
    locked_by_user_id: uuid.UUID
    locked_by_name: str | None = None
    notes: str | None
    locked_at: datetime


class EmployeeMonthDayItem(BaseModel):
    work_date: date
    entrada_local: datetime | None = None
    saida_intervalo_local: datetime | None = None
    retorno_intervalo_local: datetime | None = None
    saida_local: datetime | None = None
    worked_minutes: int = 0
    expected_minutes: int = 0
    balance_minutes: int = 0
    overtime_50_minutes: int = 0
    overtime_100_minutes: int = 0
    late_minutes: int = 0
    night_minutes: int = 0
    estimated_night_premium_amount: Decimal = Decimal("0.00")
    estimated_pay_amount: Decimal = Decimal("0.00")
    estimated_deduction_amount: Decimal = Decimal("0.00")
    status: DailySummaryStatus = DailySummaryStatus.INCOMPLETE
    is_holiday: bool = False
    holiday_name: str | None = None
    absence_type: str | None = None
    absence_reason: str | None = None
    has_adjustments: bool = False
    has_geofence_alert: bool = False


class EmployeeMonthDetailResponse(BaseModel):
    user_id: uuid.UUID
    full_name: str
    email: str
    employee_code: str | None
    year: int
    month: int
    is_period_locked: bool
    total_worked_minutes: int
    total_expected_minutes: int
    accumulated_balance_minutes: int
    total_overtime_50_minutes: int
    total_overtime_100_minutes: int
    total_late_minutes: int
    total_night_minutes: int
    total_estimated_night_premium_amount: Decimal
    total_estimated_pay_amount: Decimal
    total_estimated_deduction_amount: Decimal
    days: list[EmployeeMonthDayItem]

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.models.enums import AuthMethod, DailySummaryStatus

LiveEmployeeStatusType = Literal[
    "EM_EXPEDIENTE",
    "EM_INTERVALO",
    "ENCERRADO",
    "ATRASADO",
    "AUSENTE",
    "FOLGA",
]


class DailySummaryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    work_date: date
    worked_minutes: int
    expected_minutes: int
    balance_minutes: int
    overtime_50_minutes: int
    overtime_100_minutes: int
    late_minutes: int
    night_minutes: int = 0
    estimated_night_premium_amount: Decimal = Decimal("0.00")
    estimated_pay_amount: Decimal
    estimated_deduction_amount: Decimal
    status: DailySummaryStatus
    recalculated_at: datetime


class LiveEmployeeRow(BaseModel):
    user_id: uuid.UUID
    full_name: str
    email: str
    employee_code: str | None
    live_status: LiveEmployeeStatusType
    entrada_local: datetime | None = None
    saida_intervalo_local: datetime | None = None
    retorno_intervalo_local: datetime | None = None
    saida_local: datetime | None = None
    last_auth_method: AuthMethod | None = None
    last_is_within_geofence: bool | None = None
    last_latitude: Decimal | None = None
    last_longitude: Decimal | None = None
    today_worked_minutes: int = 0
    today_expected_minutes: int = 0
    today_balance_minutes: int = 0
    month_time_bank_balance_minutes: int = 0
    month_overtime_minutes: int = 0
    month_late_minutes: int = 0
    month_night_minutes: int = 0
    month_estimated_pay_amount: Decimal = Decimal("0.00")
    month_estimated_deduction_amount: Decimal = Decimal("0.00")
    has_inconsistency: bool = False
    inconsistency_reason: str | None = None


class DashboardKpis(BaseModel):
    total_active_employees: int
    working_now: int
    on_break: int
    finished_today: int
    late_or_absent: int
    day_off: int
    geofence_alerts_today: int
    inconsistency_alerts: int
    month_overtime_minutes: int
    month_estimated_pay_amount: Decimal
    month_late_minutes: int
    month_estimated_deduction_amount: Decimal


class DashboardSummaryResponse(BaseModel):
    organization_id: uuid.UUID
    organization_name: str
    reference_date: date
    month_start: date
    month_end: date
    server_time_utc: datetime
    server_time_local: datetime
    timezone: str
    kpis: DashboardKpis
    employees: list[LiveEmployeeRow]


class MyPeriodSummaryResponse(BaseModel):
    user_id: uuid.UUID
    full_name: str
    employee_code: str | None
    start_date: date
    end_date: date
    total_worked_minutes: int
    total_expected_minutes: int
    accumulated_balance_minutes: int
    total_overtime_50_minutes: int
    total_overtime_100_minutes: int
    total_late_minutes: int
    total_night_minutes: int = 0
    total_estimated_night_premium_amount: Decimal = Decimal("0.00")
    total_estimated_pay_amount: Decimal
    total_estimated_deduction_amount: Decimal
    days: list[DailySummaryResponse]


class RecalculateRequest(BaseModel):
    start_date: date
    end_date: date
    user_id: uuid.UUID | None = None


class RecalculateResponse(BaseModel):
    recalculated_count: int
    start_date: date
    end_date: date

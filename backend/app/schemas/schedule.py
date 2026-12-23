import uuid
from datetime import date, datetime, time
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.enums import SalaryType


def _time_to_minutes(t: time) -> int:
    return t.hour * 60 + t.minute


def compute_expected_minutes(
    *,
    is_workday: bool,
    expected_entry: time | None,
    expected_break_start: time | None,
    expected_break_end: time | None,
    expected_break_minutes: int | None = None,
    expected_exit: time | None,
) -> int:
    """
    Calcula minutos liquidos previstos para o dia, suportando:
    - turno diurno e noturno;
    - intervalo fixo (expected_break_start..expected_break_end);
    - intervalo flexivel por duracao (expected_break_minutes, ex.: 15 min de estagiario).
    """
    if not is_workday:
        return 0
    if expected_entry is None or expected_exit is None:
        return 0

    entry_m = _time_to_minutes(expected_entry)
    exit_m = _time_to_minutes(expected_exit)
    if exit_m <= entry_m:
        exit_m += 24 * 60  # virada de turno noturno

    gross = exit_m - entry_m
    break_duration = 0
    if expected_break_start is not None and expected_break_end is not None:
        bs_m = _time_to_minutes(expected_break_start)
        be_m = _time_to_minutes(expected_break_end)
        if bs_m < entry_m:
            bs_m += 24 * 60
        if be_m <= bs_m:
            be_m += 24 * 60
        break_duration = be_m - bs_m
    elif expected_break_minutes is not None and expected_break_minutes > 0:
        break_duration = expected_break_minutes

    net = gross - break_duration
    if net <= 0:
        raise ValueError("Carga horaria liquida prevista deve ser maior que zero.")
    return net


class WorkScheduleDayInput(BaseModel):
    day_of_week: int = Field(ge=0, le=6, description="0=Dom, 1=Seg, ..., 6=Sab")
    is_workday: bool = True
    expected_entry: time | None = None
    expected_break_start: time | None = None
    expected_break_end: time | None = None
    expected_break_minutes: int | None = Field(
        default=None,
        ge=0,
        le=480,
        description="Duracao do intervalo flexivel em minutos (usado quando nao ha horario fixo de intervalo).",
    )
    expected_exit: time | None = None
    expected_work_minutes: int | None = Field(default=None, ge=0, le=1440)

    @model_validator(mode="after")
    def validate_day_times(self) -> "WorkScheduleDayInput":
        if not self.is_workday:
            self.expected_entry = None
            self.expected_break_start = None
            self.expected_break_end = None
            self.expected_break_minutes = None
            self.expected_exit = None
            self.expected_work_minutes = 0
            return self

        if self.expected_entry is None or self.expected_exit is None:
            raise ValueError(
                f"Dia util (day_of_week={self.day_of_week}) exige expected_entry e expected_exit."
            )

        has_bs = self.expected_break_start is not None
        has_be = self.expected_break_end is not None
        if has_bs != has_be:
            raise ValueError(
                f"Dia {self.day_of_week}: informe ambos expected_break_start e expected_break_end ou nenhum."
            )

        # Quando ha horario fixo de intervalo, o intervalo flexivel fica nulo para evitar ambiguidade
        if has_bs and has_be:
            self.expected_break_minutes = None
        elif self.expected_break_minutes == 0:
            self.expected_break_minutes = None

        computed = compute_expected_minutes(
            is_workday=self.is_workday,
            expected_entry=self.expected_entry,
            expected_break_start=self.expected_break_start,
            expected_break_end=self.expected_break_end,
            expected_break_minutes=self.expected_break_minutes,
            expected_exit=self.expected_exit,
        )
        if self.expected_work_minutes is None:
            self.expected_work_minutes = computed
        elif self.expected_work_minutes == 0:
            raise ValueError("Dia util deve ter expected_work_minutes > 0.")
        return self


class WorkScheduleCreate(BaseModel):
    effective_from: date
    effective_to: date | None = None
    tolerance_minutes_per_punch: int = Field(default=5, ge=0, le=60)
    tolerance_minutes_daily: int = Field(default=10, ge=0, le=120)
    salary_type: SalaryType = SalaryType.MONTHLY
    base_salary_or_rate: Decimal = Field(ge=Decimal("0.00"), max_digits=12, decimal_places=2)
    monthly_hours_divisor: int = Field(default=220, ge=1, le=744)
    overtime_multiplier_weekday: Decimal = Field(
        default=Decimal("1.50"), ge=Decimal("1.00"), le=Decimal("5.00"), max_digits=4, decimal_places=2
    )
    overtime_multiplier_holiday: Decimal = Field(
        default=Decimal("2.00"), ge=Decimal("1.00"), le=Decimal("5.00"), max_digits=4, decimal_places=2
    )
    time_bank_enabled: bool = False
    days: list[WorkScheduleDayInput] = Field(min_length=1, max_length=7)

    @model_validator(mode="after")
    def validate_schedule(self) -> "WorkScheduleCreate":
        if self.effective_to is not None and self.effective_to < self.effective_from:
            raise ValueError("effective_to nao pode ser anterior a effective_from.")
        dows = [d.day_of_week for d in self.days]
        if len(dows) != len(set(dows)):
            raise ValueError("Nao e permitido duplicar day_of_week na mesma jornada.")
        return self


class WorkScheduleUpdate(BaseModel):
    effective_to: date | None = None
    tolerance_minutes_per_punch: int | None = Field(default=None, ge=0, le=60)
    tolerance_minutes_daily: int | None = Field(default=None, ge=0, le=120)
    salary_type: SalaryType | None = None
    base_salary_or_rate: Decimal | None = Field(
        default=None, ge=Decimal("0.00"), max_digits=12, decimal_places=2
    )
    monthly_hours_divisor: int | None = Field(default=None, ge=1, le=744)
    overtime_multiplier_weekday: Decimal | None = Field(
        default=None, ge=Decimal("1.00"), le=Decimal("5.00"), max_digits=4, decimal_places=2
    )
    overtime_multiplier_holiday: Decimal | None = Field(
        default=None, ge=Decimal("1.00"), le=Decimal("5.00"), max_digits=4, decimal_places=2
    )
    time_bank_enabled: bool | None = None
    days: list[WorkScheduleDayInput] | None = Field(default=None, min_length=1, max_length=7)

    @model_validator(mode="after")
    def validate_days_unique(self) -> "WorkScheduleUpdate":
        if self.days is not None:
            dows = [d.day_of_week for d in self.days]
            if len(dows) != len(set(dows)):
                raise ValueError("Nao e permitido duplicar day_of_week na mesma jornada.")
        return self


class WorkScheduleDayResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    day_of_week: int
    is_workday: bool
    expected_entry: time | None
    expected_break_start: time | None
    expected_break_end: time | None
    expected_break_minutes: int | None = None
    expected_exit: time | None
    expected_work_minutes: int


class WorkScheduleResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organization_id: uuid.UUID
    user_id: uuid.UUID
    effective_from: date
    effective_to: date | None
    tolerance_minutes_per_punch: int
    tolerance_minutes_daily: int
    salary_type: SalaryType
    base_salary_or_rate: Decimal
    monthly_hours_divisor: int
    overtime_multiplier_weekday: Decimal
    overtime_multiplier_holiday: Decimal
    time_bank_enabled: bool
    created_at: datetime
    updated_at: datetime
    days: list[WorkScheduleDayResponse]

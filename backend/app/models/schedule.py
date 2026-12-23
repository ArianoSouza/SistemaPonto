import uuid
from datetime import date, datetime, time, timezone
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    Time,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.models.enums import SalaryType


class WorkSchedule(Base):
    __tablename__ = "work_schedules"
    __table_args__ = (
        CheckConstraint(
            "effective_to IS NULL OR effective_to >= effective_from",
            name="schedule_effective_range",
        ),
        CheckConstraint("base_salary_or_rate >= 0", name="schedule_salary_non_negative"),
        CheckConstraint("monthly_hours_divisor > 0", name="schedule_divisor_positive"),
        Index(
            "ix_work_schedules_org_user_effective",
            "organization_id",
            "user_id",
            "effective_from",
            "effective_to",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    organization_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("organizations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    effective_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    tolerance_minutes_per_punch: Mapped[int] = mapped_column(
        Integer, nullable=False, default=5, server_default=text("5")
    )
    tolerance_minutes_daily: Mapped[int] = mapped_column(
        Integer, nullable=False, default=10, server_default=text("10")
    )
    salary_type: Mapped[SalaryType] = mapped_column(
        Enum(SalaryType, name="salary_type"),
        nullable=False,
    )
    base_salary_or_rate: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    monthly_hours_divisor: Mapped[int] = mapped_column(
        Integer, nullable=False, default=220, server_default=text("220")
    )
    overtime_multiplier_weekday: Mapped[Decimal] = mapped_column(
        Numeric(4, 2),
        nullable=False,
        default=Decimal("1.50"),
        server_default=text("1.50"),
    )
    overtime_multiplier_holiday: Mapped[Decimal] = mapped_column(
        Numeric(4, 2),
        nullable=False,
        default=Decimal("2.00"),
        server_default=text("2.00"),
    )
    time_bank_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        server_default=func.now(),
    )

    days: Mapped[list["WorkScheduleDay"]] = relationship(
        "WorkScheduleDay",
        back_populates="work_schedule",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by="WorkScheduleDay.day_of_week",
    )


class WorkScheduleDay(Base):
    __tablename__ = "work_schedule_days"
    __table_args__ = (
        UniqueConstraint(
            "work_schedule_id", "day_of_week", name="uq_work_schedule_days_schedule_dow"
        ),
        CheckConstraint(
            "day_of_week >= 0 AND day_of_week <= 6",
            name="schedule_day_of_week_range",
        ),
        CheckConstraint(
            "expected_work_minutes >= 0",
            name="schedule_expected_minutes_non_negative",
        ),
        CheckConstraint(
            "expected_break_minutes IS NULL OR (expected_break_minutes >= 0 AND expected_break_minutes <= 480)",
            name="schedule_break_minutes_range",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    work_schedule_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("work_schedules.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    day_of_week: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    is_workday: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    expected_entry: Mapped[time | None] = mapped_column(Time, nullable=True)
    expected_break_start: Mapped[time | None] = mapped_column(Time, nullable=True)
    expected_break_end: Mapped[time | None] = mapped_column(Time, nullable=True)
    expected_break_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    expected_exit: Mapped[time | None] = mapped_column(Time, nullable=True)
    expected_work_minutes: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )

    work_schedule: Mapped["WorkSchedule"] = relationship(
        "WorkSchedule", back_populates="days"
    )

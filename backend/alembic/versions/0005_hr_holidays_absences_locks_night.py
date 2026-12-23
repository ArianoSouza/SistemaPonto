"""Add holidays, justified_absences, payroll_period_locks and night shift premium columns on daily_summaries.

Revision ID: 0005_hr_holidays_absences_locks_night
Revises: 0004_add_flexible_break_minutes
Create Date: 2026-12-23
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0005_hr_rules_and_night_premium"
down_revision: Union[str, None] = "0004_add_flexible_break_minutes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Colunas de adicional noturno (CLT Art. 73) em daily_summaries
    op.add_column(
        "daily_summaries",
        sa.Column("night_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
    )
    op.add_column(
        "daily_summaries",
        sa.Column(
            "estimated_night_premium_amount",
            sa.Numeric(12, 2),
            nullable=False,
            server_default=sa.text("0.00"),
        ),
    )

    # 2. Tabela de feriados por organizacao
    op.create_table(
        "holidays",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("holiday_date", sa.Date(), nullable=False),
        sa.Column("name", sa.String(length=150), nullable=False),
        sa.Column(
            "is_recurring_yearly",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["organizations.id"],
            name="fk_holidays_organization_id_organizations",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("organization_id", "holiday_date", name="uq_holidays_org_date"),
    )
    op.create_index("ix_holidays_organization_id", "holidays", ["organization_id"])
    op.create_index("ix_holidays_org_date", "holidays", ["organization_id", "holiday_date"])

    # 3. Tabela de abonos / atestados / ferias (JUSTIFIED)
    op.create_table(
        "justified_absences",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        sa.Column("absence_type", sa.String(length=32), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("approved_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["organizations.id"],
            name="fk_justified_absences_organization_id_organizations",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name="fk_justified_absences_user_id_users",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["approved_by_user_id"],
            ["users.id"],
            name="fk_justified_absences_approved_by_user_id_users",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint(
            "end_date >= start_date",
            name="ck_justified_absences_date_range",
        ),
    )
    op.create_index(
        "ix_justified_absences_organization_id", "justified_absences", ["organization_id"]
    )
    op.create_index("ix_justified_absences_user_id", "justified_absences", ["user_id"])
    op.create_index(
        "ix_justified_absences_org_user_range",
        "justified_absences",
        ["organization_id", "user_id", "start_date", "end_date"],
    )

    # 4. Tabela de fechamento de competencia mensal (trava de alteracoes retroativas)
    op.create_table(
        "payroll_period_locks",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("year", sa.SmallInteger(), nullable=False),
        sa.Column("month", sa.SmallInteger(), nullable=False),
        sa.Column("locked_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column(
            "locked_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["organizations.id"],
            name="fk_payroll_period_locks_organization_id_organizations",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["locked_by_user_id"],
            ["users.id"],
            name="fk_payroll_period_locks_locked_by_user_id_users",
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint(
            "organization_id", "year", "month", name="uq_payroll_period_locks_org_ym"
        ),
        sa.CheckConstraint(
            "month >= 1 AND month <= 12", name="ck_payroll_period_locks_month_range"
        ),
        sa.CheckConstraint(
            "year >= 2000 AND year <= 2100", name="ck_payroll_period_locks_year_range"
        ),
    )
    op.create_index(
        "ix_payroll_period_locks_organization_id", "payroll_period_locks", ["organization_id"]
    )


def downgrade() -> None:
    op.drop_table("payroll_period_locks")
    op.drop_table("justified_absences")
    op.drop_table("holidays")
    op.drop_column("daily_summaries", "estimated_night_premium_amount")
    op.drop_column("daily_summaries", "night_minutes")

"""Add expected_break_minutes to work_schedule_days for flexible break durations (e.g., 15 min intern break).

Revision ID: 0004_add_flexible_break_minutes
Revises: 0003_add_pin_lookup_hash
Create Date: 2026-12-23
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0004_add_flexible_break_minutes"
down_revision: Union[str, None] = "0003_add_pin_lookup_hash"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "work_schedule_days",
        sa.Column("expected_break_minutes", sa.Integer(), nullable=True),
    )
    op.create_check_constraint(
        "ck_work_schedule_days_schedule_break_minutes_range",
        "work_schedule_days",
        "expected_break_minutes IS NULL OR (expected_break_minutes >= 0 AND expected_break_minutes <= 480)",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_work_schedule_days_schedule_break_minutes_range",
        "work_schedule_days",
        type_="check",
    )
    op.drop_column("work_schedule_days", "expected_break_minutes")

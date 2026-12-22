"""Add TOTEM role to user_role enum for dedicated kiosk devices.

Revision ID: 0002_add_totem_role
Revises: 0001_initial_schema
Create Date: 2026-12-22
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0002_add_totem_role"
down_revision: Union[str, None] = "0001_initial_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'TOTEM'")


def downgrade() -> None:
    # PostgreSQL nao suporta remocao direta de valor de ENUM sem recriacao do tipo
    pass

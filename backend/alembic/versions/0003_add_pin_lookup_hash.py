"""Add pin_lookup_hash (HMAC-SHA256) to users with per-organization uniqueness for PIN-only Totem lookup.

Revision ID: 0003_add_pin_lookup_hash
Revises: 0002_add_totem_role
Create Date: 2026-12-22
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0003_add_pin_lookup_hash"
down_revision: Union[str, None] = "0002_add_totem_role"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("pin_lookup_hash", sa.String(length=64), nullable=True))
    op.create_unique_constraint(
        "uq_users_org_pin_lookup_hash",
        "users",
        ["organization_id", "pin_lookup_hash"],
    )
    op.create_index(
        "ix_users_org_pin_lookup",
        "users",
        ["organization_id", "pin_lookup_hash"],
    )


def downgrade() -> None:
    op.drop_index("ix_users_org_pin_lookup", table_name="users")
    op.drop_constraint("uq_users_org_pin_lookup_hash", "users", type_="unique")
    op.drop_column("users", "pin_lookup_hash")

"""Initial schema: multi-tenant organizations, users, biometrics, schedules, immutable time entries, adjustments, summaries, audit logs.

Revision ID: 0001_initial_schema
Revises:
Create Date: 2026-12-22
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from pgvector.sqlalchemy import Vector
from sqlalchemy.dialects import postgresql

revision: str = "0001_initial_schema"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


user_role_enum = postgresql.ENUM("ADM_MASTER", "ADM", "FUNCIONARIO", name="user_role", create_type=False)
salary_type_enum = postgresql.ENUM("MONTHLY", "HOURLY", name="salary_type", create_type=False)
punch_type_enum = postgresql.ENUM(
    "ENTRADA", "SAIDA_INTERVALO", "RETORNO_INTERVALO", "SAIDA", name="punch_type", create_type=False
)
auth_method_enum = postgresql.ENUM("FACIAL", "PIN", name="auth_method", create_type=False)
adjustment_action_enum = postgresql.ENUM(
    "ADD_MISSING", "OVERRIDE_TIME", "DISREGARD", name="adjustment_action", create_type=False
)
daily_summary_status_enum = postgresql.ENUM(
    "COMPLETE", "INCOMPLETE", "ABSENT", "DAY_OFF", "JUSTIFIED", name="daily_summary_status", create_type=False
)


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS vector")
    op.execute("CREATE EXTENSION IF NOT EXISTS pgcrypto")

    bind = op.get_bind()
    user_role_enum.create(bind, checkfirst=True)
    salary_type_enum.create(bind, checkfirst=True)
    punch_type_enum.create(bind, checkfirst=True)
    auth_method_enum.create(bind, checkfirst=True)
    adjustment_action_enum.create(bind, checkfirst=True)
    daily_summary_status_enum.create(bind, checkfirst=True)

    # 1. organizations
    op.create_table(
        "organizations",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("cnpj_or_doc", sa.String(length=32), nullable=False),
        sa.Column("timezone", sa.String(length=64), nullable=False, server_default="America/Sao_Paulo"),
        sa.Column("geofence_lat", sa.Numeric(10, 7), nullable=True),
        sa.Column("geofence_lng", sa.Numeric(10, 7), nullable=True),
        sa.Column("geofence_radius_meters", sa.Integer(), nullable=True),
        sa.Column("geofence_enforce", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("allow_pin_fallback", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("cnpj_or_doc", name="uq_organizations_cnpj_or_doc"),
    )
    op.create_index("ix_organizations_cnpj_or_doc", "organizations", ["cnpj_or_doc"])

    # 2. users
    op.create_table(
        "users",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("full_name", sa.String(length=200), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("employee_code", sa.String(length=64), nullable=True),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("pin_hash", sa.String(length=255), nullable=True),
        sa.Column("role", user_role_enum, nullable=False),
        sa.Column("biometric_consent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], name="fk_users_organization_id_organizations", ondelete="RESTRICT"),
        sa.UniqueConstraint("email", name="uq_users_email"),
        sa.UniqueConstraint("organization_id", "employee_code", name="uq_users_org_employee_code"),
        sa.CheckConstraint(
            "(role = 'ADM_MASTER' AND organization_id IS NULL) OR (role <> 'ADM_MASTER' AND organization_id IS NOT NULL)",
            name="ck_users_user_role_organization_consistency",
        ),
    )
    op.create_index("ix_users_organization_id", "users", ["organization_id"])
    op.create_index("ix_users_email", "users", ["email"])
    op.create_index("ix_users_org_role_active", "users", ["organization_id", "role", "is_active"])

    # 2b. refresh_tokens
    op.create_table(
        "refresh_tokens",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("family_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("replaced_by_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("ip_address", postgresql.INET(), nullable=True),
        sa.Column("user_agent", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="fk_refresh_tokens_user_id_users", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["replaced_by_id"], ["refresh_tokens.id"], name="fk_refresh_tokens_replaced_by_id_refresh_tokens", ondelete="SET NULL"),
        sa.UniqueConstraint("token_hash", name="uq_refresh_tokens_token_hash"),
    )
    op.create_index("ix_refresh_tokens_user_id", "refresh_tokens", ["user_id"])
    op.create_index("ix_refresh_tokens_family_id", "refresh_tokens", ["family_id"])
    op.create_index("ix_refresh_tokens_token_hash", "refresh_tokens", ["token_hash"])
    op.create_index("ix_refresh_tokens_user_family", "refresh_tokens", ["user_id", "family_id"])

    # 3. face_embeddings
    op.create_table(
        "face_embeddings",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("embedding", Vector(512), nullable=False),
        sa.Column("model_version", sa.String(length=100), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], name="fk_face_embeddings_organization_id_organizations", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="fk_face_embeddings_user_id_users", ondelete="CASCADE"),
    )
    op.create_index("ix_face_embeddings_organization_id", "face_embeddings", ["organization_id"])
    op.create_index("ix_face_embeddings_user_id", "face_embeddings", ["user_id"])
    op.create_index("ix_face_embeddings_org_user_active", "face_embeddings", ["organization_id", "user_id", "is_active"])
    op.execute(
        "CREATE INDEX ix_face_embeddings_embedding_hnsw ON face_embeddings "
        "USING hnsw (embedding vector_cosine_ops)"
    )

    # 4. work_schedules
    op.create_table(
        "work_schedules",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column("effective_to", sa.Date(), nullable=True),
        sa.Column("tolerance_minutes_per_punch", sa.Integer(), nullable=False, server_default=sa.text("5")),
        sa.Column("tolerance_minutes_daily", sa.Integer(), nullable=False, server_default=sa.text("10")),
        sa.Column("salary_type", salary_type_enum, nullable=False),
        sa.Column("base_salary_or_rate", sa.Numeric(12, 2), nullable=False),
        sa.Column("monthly_hours_divisor", sa.Integer(), nullable=False, server_default=sa.text("220")),
        sa.Column("overtime_multiplier_weekday", sa.Numeric(4, 2), nullable=False, server_default=sa.text("1.50")),
        sa.Column("overtime_multiplier_holiday", sa.Numeric(4, 2), nullable=False, server_default=sa.text("2.00")),
        sa.Column("time_bank_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], name="fk_work_schedules_organization_id_organizations", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="fk_work_schedules_user_id_users", ondelete="CASCADE"),
        sa.CheckConstraint("effective_to IS NULL OR effective_to >= effective_from", name="ck_work_schedules_schedule_effective_range"),
        sa.CheckConstraint("base_salary_or_rate >= 0", name="ck_work_schedules_schedule_salary_non_negative"),
        sa.CheckConstraint("monthly_hours_divisor > 0", name="ck_work_schedules_schedule_divisor_positive"),
    )
    op.create_index("ix_work_schedules_organization_id", "work_schedules", ["organization_id"])
    op.create_index("ix_work_schedules_user_id", "work_schedules", ["user_id"])
    op.create_index(
        "ix_work_schedules_org_user_effective",
        "work_schedules",
        ["organization_id", "user_id", "effective_from", "effective_to"],
    )

    # 5. work_schedule_days
    op.create_table(
        "work_schedule_days",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("work_schedule_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("day_of_week", sa.SmallInteger(), nullable=False),
        sa.Column("is_workday", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("expected_entry", sa.Time(), nullable=True),
        sa.Column("expected_break_start", sa.Time(), nullable=True),
        sa.Column("expected_break_end", sa.Time(), nullable=True),
        sa.Column("expected_exit", sa.Time(), nullable=True),
        sa.Column("expected_work_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.ForeignKeyConstraint(["work_schedule_id"], ["work_schedules.id"], name="fk_work_schedule_days_work_schedule_id_work_schedules", ondelete="CASCADE"),
        sa.UniqueConstraint("work_schedule_id", "day_of_week", name="uq_work_schedule_days_schedule_dow"),
        sa.CheckConstraint("day_of_week >= 0 AND day_of_week <= 6", name="ck_work_schedule_days_schedule_day_of_week_range"),
        sa.CheckConstraint("expected_work_minutes >= 0", name="ck_work_schedule_days_schedule_expected_minutes_non_negative"),
    )
    op.create_index("ix_work_schedule_days_work_schedule_id", "work_schedule_days", ["work_schedule_id"])

    # 6. time_entries (APPEND-ONLY / IMUTAVEL)
    op.create_table(
        "time_entries",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("nsr", sa.BigInteger(), nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("work_date", sa.Date(), nullable=False),
        sa.Column("entry_type", punch_type_enum, nullable=False),
        sa.Column("recorded_at_utc", sa.DateTime(timezone=True), nullable=False),
        sa.Column("client_reported_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("auth_method", auth_method_enum, nullable=False),
        sa.Column("facial_confidence", sa.Numeric(5, 4), nullable=True),
        sa.Column("latitude", sa.Numeric(10, 7), nullable=False),
        sa.Column("longitude", sa.Numeric(10, 7), nullable=False),
        sa.Column("geo_accuracy_meters", sa.Numeric(8, 2), nullable=True),
        sa.Column("is_within_geofence", sa.Boolean(), nullable=True),
        sa.Column("ip_address", postgresql.INET(), nullable=True),
        sa.Column("device_fingerprint", sa.Text(), nullable=True),
        sa.Column("evidence_photo_key", sa.Text(), nullable=True),
        sa.Column("previous_hash", sa.CHAR(length=64), nullable=False),
        sa.Column("record_hash", sa.CHAR(length=64), nullable=False),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], name="fk_time_entries_organization_id_organizations", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="fk_time_entries_user_id_users", ondelete="RESTRICT"),
        sa.UniqueConstraint("organization_id", "nsr", name="uq_time_entries_org_nsr"),
    )
    op.create_index("ix_time_entries_organization_id", "time_entries", ["organization_id"])
    op.create_index("ix_time_entries_user_id", "time_entries", ["user_id"])
    op.create_index("ix_time_entries_org_user_date", "time_entries", ["organization_id", "user_id", "work_date"])
    op.create_index("ix_time_entries_org_date", "time_entries", ["organization_id", "work_date"])

    # Trigger de imutabilidade no banco para time_entries
    op.execute(
        """
        CREATE OR REPLACE FUNCTION prevent_time_entry_mutation()
        RETURNS TRIGGER AS $$
        BEGIN
            RAISE EXCEPTION 'time_entries e imutavel (append-only): operacao % nao permitida.', TG_OP;
        END;
        $$ LANGUAGE plpgsql;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_time_entries_immutable
        BEFORE UPDATE OR DELETE ON time_entries
        FOR EACH ROW
        EXECUTE FUNCTION prevent_time_entry_mutation();
        """
    )

    # 7. time_entry_adjustments
    op.create_table(
        "time_entry_adjustments",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("original_entry_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("work_date", sa.Date(), nullable=False),
        sa.Column("entry_type", punch_type_enum, nullable=False),
        sa.Column("adjusted_timestamp_utc", sa.DateTime(timezone=True), nullable=True),
        sa.Column("action", adjustment_action_enum, nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("approved_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], name="fk_time_entry_adjustments_organization_id_organizations", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["original_entry_id"], ["time_entries.id"], name="fk_time_entry_adjustments_original_entry_id_time_entries", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="fk_time_entry_adjustments_user_id_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["approved_by_user_id"], ["users.id"], name="fk_time_entry_adjustments_approved_by_user_id_users", ondelete="RESTRICT"),
    )
    op.create_index("ix_time_entry_adjustments_organization_id", "time_entry_adjustments", ["organization_id"])
    op.create_index("ix_time_entry_adjustments_user_id", "time_entry_adjustments", ["user_id"])
    op.create_index(
        "ix_time_entry_adjustments_org_user_date",
        "time_entry_adjustments",
        ["organization_id", "user_id", "work_date"],
    )

    # 8. daily_summaries
    op.create_table(
        "daily_summaries",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("work_date", sa.Date(), nullable=False),
        sa.Column("worked_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("expected_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("balance_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("overtime_50_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("overtime_100_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("late_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("estimated_pay_amount", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("estimated_deduction_amount", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("status", daily_summary_status_enum, nullable=False, server_default="INCOMPLETE"),
        sa.Column("recalculated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], name="fk_daily_summaries_organization_id_organizations", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="fk_daily_summaries_user_id_users", ondelete="CASCADE"),
        sa.UniqueConstraint("organization_id", "user_id", "work_date", name="uq_daily_summaries_org_user_date"),
    )
    op.create_index("ix_daily_summaries_organization_id", "daily_summaries", ["organization_id"])
    op.create_index("ix_daily_summaries_user_id", "daily_summaries", ["user_id"])
    op.create_index("ix_daily_summaries_org_date", "daily_summaries", ["organization_id", "work_date"])

    # 9. audit_logs
    op.create_table(
        "audit_logs",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("action", sa.String(length=100), nullable=False),
        sa.Column("entity_type", sa.String(length=100), nullable=False),
        sa.Column("entity_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("old_values", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("new_values", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("ip_address", postgresql.INET(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], name="fk_audit_logs_organization_id_organizations", ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["actor_user_id"], ["users.id"], name="fk_audit_logs_actor_user_id_users", ondelete="SET NULL"),
    )
    op.create_index("ix_audit_logs_organization_id", "audit_logs", ["organization_id"])
    op.create_index("ix_audit_logs_actor_user_id", "audit_logs", ["actor_user_id"])
    op.create_index("ix_audit_logs_org_created", "audit_logs", ["organization_id", "created_at"])
    op.create_index("ix_audit_logs_entity", "audit_logs", ["entity_type", "entity_id"])


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_time_entries_immutable ON time_entries")
    op.execute("DROP FUNCTION IF EXISTS prevent_time_entry_mutation()")

    op.drop_table("audit_logs")
    op.drop_table("daily_summaries")
    op.drop_table("time_entry_adjustments")
    op.drop_table("time_entries")
    op.drop_table("work_schedule_days")
    op.drop_table("work_schedules")
    op.drop_table("face_embeddings")
    op.drop_table("refresh_tokens")
    op.drop_table("users")
    op.drop_table("organizations")

    bind = op.get_bind()
    daily_summary_status_enum.drop(bind, checkfirst=True)
    adjustment_action_enum.drop(bind, checkfirst=True)
    auth_method_enum.drop(bind, checkfirst=True)
    punch_type_enum.drop(bind, checkfirst=True)
    salary_type_enum.drop(bind, checkfirst=True)
    user_role_enum.drop(bind, checkfirst=True)

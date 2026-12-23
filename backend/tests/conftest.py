import os
import subprocess
from collections.abc import AsyncGenerator

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.core.rate_limit import limiter
from app.db.session import get_db
from app.main import app
from app.services.biometrics import reset_biometric_provider


@pytest.fixture(scope="session", autouse=True)
def apply_test_migrations() -> None:
    """Aplica as migracoes Alembic no banco de testes antes da suite."""
    env = os.environ.copy()
    env["DATABASE_URL"] = settings.database_url_test
    env["APP_ENV"] = "test"
    subprocess.run(["alembic", "upgrade", "head"], check=True, env=env)


@pytest_asyncio.fixture
async def db_session() -> AsyncGenerator[AsyncSession, None]:
    engine = create_async_engine(settings.database_url_test, poolclass=NullPool, future=True)
    session_factory = async_sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
        autocommit=False,
    )

    async with session_factory() as session:
        await session.execute(
            text(
                "TRUNCATE TABLE "
                "audit_logs, payroll_period_locks, justified_absences, holidays, "
                "daily_summaries, time_entry_adjustments, time_entries, "
                "work_schedule_days, work_schedules, face_embeddings, refresh_tokens, "
                "users, organizations RESTART IDENTITY CASCADE"
            )
        )
        await session.commit()
        yield session

    await engine.dispose()


@pytest_asyncio.fixture
async def client(db_session: AsyncSession) -> AsyncGenerator[AsyncClient, None]:
    limiter.enabled = False
    original_provider = settings.biometric_provider
    settings.biometric_provider = "stub"
    reset_biometric_provider()

    async def _override_get_db() -> AsyncGenerator[AsyncSession, None]:
        yield db_session

    app.dependency_overrides[get_db] = _override_get_db
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as async_client:
        yield async_client

    app.dependency_overrides.clear()
    limiter.enabled = settings.rate_limit_enabled
    settings.biometric_provider = original_provider
    reset_biometric_provider()

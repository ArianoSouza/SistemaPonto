from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import hash_secret
from app.models.enums import UserRole
from app.models.user import User
from app.services.audit_service import record_audit_log


async def seed_master_admin(db: AsyncSession) -> tuple[User, bool]:
    """Cria o primeiro ADM_MASTER de forma idempotente usando variaveis de ambiente."""
    email = settings.seed_master_email.strip().lower()
    result = await db.execute(select(User).where(User.email == email))
    existing = result.scalar_one_or_none()
    if existing is not None:
        return existing, False

    master = User(
        organization_id=None,
        full_name=settings.seed_master_name,
        email=email,
        employee_code=None,
        password_hash=hash_secret(settings.seed_master_password),
        pin_hash=None,
        role=UserRole.ADM_MASTER,
        is_active=True,
    )
    db.add(master)
    await db.flush()
    await record_audit_log(
        db,
        action="SEED_ADM_MASTER",
        entity_type="user",
        actor_user_id=master.id,
        entity_id=master.id,
        new_values={"email": email, "role": UserRole.ADM_MASTER.value},
    )
    await db.commit()
    await db.refresh(master)
    return master, True

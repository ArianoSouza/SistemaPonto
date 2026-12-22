import asyncio

from app.db.session import AsyncSessionLocal
from app.services.seed_service import seed_master_admin


async def main() -> None:
    async with AsyncSessionLocal() as db:
        master, created = await seed_master_admin(db)
        status_msg = "criado" if created else "ja existente"
        print(f"ADM_MASTER ({master.email}) {status_msg} [id={master.id}]")


if __name__ == "__main__":
    asyncio.run(main())

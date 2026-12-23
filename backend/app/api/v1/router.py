from fastapi import APIRouter

from app.api.v1 import (
    adjustments,
    audit_and_exports,
    auth,
    biometrics,
    dashboard,
    health,
    hr,
    organizations,
    punches,
    schedules,
    users,
)

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(organizations.router)
api_router.include_router(users.router)
api_router.include_router(biometrics.router)
api_router.include_router(schedules.router)
api_router.include_router(punches.router)
api_router.include_router(dashboard.router)
api_router.include_router(adjustments.router)
api_router.include_router(hr.router)
api_router.include_router(audit_and_exports.router)

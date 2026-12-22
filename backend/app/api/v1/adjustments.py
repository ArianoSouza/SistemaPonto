import uuid
from datetime import date

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import TenantContext, get_client_ip, require_roles, require_tenant_user
from app.core.timezone import to_local_tz
from app.db.session import get_db
from app.models.enums import UserRole
from app.schemas.adjustment import TimeEntryAdjustmentCreate, TimeEntryAdjustmentResponse
from app.services.adjustment_service import create_time_entry_adjustment, list_adjustments

router = APIRouter(prefix="/adjustments", tags=["adjustments"])


@router.post("", response_model=TimeEntryAdjustmentResponse, status_code=status.HTTP_201_CREATED)
async def create_adjustment(
    request: Request,
    payload: TimeEntryAdjustmentCreate,
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> TimeEntryAdjustmentResponse:
    assert ctx.organization_id is not None
    adj, org, target_user, approver = await create_time_entry_adjustment(
        db,
        organization_id=ctx.organization_id,
        actor_user_id=ctx.user_id,
        payload=payload,
        ip_address=get_client_ip(request),
    )
    return TimeEntryAdjustmentResponse(
        id=adj.id,
        organization_id=adj.organization_id,
        original_entry_id=adj.original_entry_id,
        user_id=adj.user_id,
        user_name=target_user.full_name,
        work_date=adj.work_date,
        entry_type=adj.entry_type,
        adjusted_timestamp_utc=adj.adjusted_timestamp_utc,
        adjusted_time_local=(
            to_local_tz(adj.adjusted_timestamp_utc, org.timezone)
            if adj.adjusted_timestamp_utc
            else None
        ),
        action=adj.action,
        reason=adj.reason,
        approved_by_user_id=adj.approved_by_user_id,
        approved_by_name=approver.full_name,
        created_at=adj.created_at,
    )


@router.get("", response_model=list[TimeEntryAdjustmentResponse])
async def get_org_adjustments(
    user_id: uuid.UUID | None = Query(default=None),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    ctx: TenantContext = Depends(require_roles(UserRole.ADM)),
    db: AsyncSession = Depends(get_db),
) -> list[TimeEntryAdjustmentResponse]:
    assert ctx.organization_id is not None
    items, _ = await list_adjustments(
        db,
        organization_id=ctx.organization_id,
        user_id=user_id,
        start_date=start_date,
        end_date=end_date,
    )
    return [TimeEntryAdjustmentResponse(**item) for item in items]


@router.get("/me", response_model=list[TimeEntryAdjustmentResponse])
async def get_my_adjustments(
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    ctx: TenantContext = Depends(require_tenant_user),
    db: AsyncSession = Depends(get_db),
) -> list[TimeEntryAdjustmentResponse]:
    assert ctx.organization_id is not None
    items, _ = await list_adjustments(
        db,
        organization_id=ctx.organization_id,
        user_id=ctx.user_id,
        start_date=start_date,
        end_date=end_date,
    )
    return [TimeEntryAdjustmentResponse(**item) for item in items]

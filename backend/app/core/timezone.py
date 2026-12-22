from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from app.core.config import settings


def get_zoneinfo(tz_name: str | None = None) -> ZoneInfo:
    return ZoneInfo(tz_name or settings.timezone)


def now_utc() -> datetime:
    """Retorna o horario autoritativo do servidor em UTC (timezone-aware)."""
    return datetime.now(timezone.utc)


def to_local_tz(dt_utc: datetime, tz_name: str | None = None) -> datetime:
    """Converte um datetime UTC para o fuso configurado (padrao America/Sao_Paulo)."""
    if dt_utc.tzinfo is None:
        dt_utc = dt_utc.replace(tzinfo=timezone.utc)
    return dt_utc.astimezone(get_zoneinfo(tz_name))


def now_local(tz_name: str | None = None) -> datetime:
    return to_local_tz(now_utc(), tz_name)


def work_date_from_utc(dt_utc: datetime, tz_name: str | None = None) -> date:
    """Extrai a data de referencia (work_date) no fuso horario local da organizacao."""
    return to_local_tz(dt_utc, tz_name).date()

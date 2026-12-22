from datetime import datetime

from pydantic import BaseModel


class HealthResponse(BaseModel):
    status: str
    database: str
    server_time_utc: datetime
    server_time_local: datetime
    timezone: str


class MessageResponse(BaseModel):
    message: str

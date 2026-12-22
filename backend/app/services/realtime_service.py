import asyncio
import json
import uuid
from collections import defaultdict
from collections.abc import AsyncGenerator
from typing import Any


class RealtimeBroadcaster:
    """
    Broadcaster SSE isolado por organization_id.
    Em deploy multi-instancia na nuvem, pode ser substituido por Redis Pub/Sub
    mantendo a mesma interface publica (subscribe / publish).
    """

    def __init__(self) -> None:
        self._channels: dict[uuid.UUID, set[asyncio.Queue[str]]] = defaultdict(set)

    async def publish(self, organization_id: uuid.UUID, event_type: str, data: dict[str, Any]) -> None:
        queues = list(self._channels.get(organization_id, ()))
        if not queues:
            return
        payload = f"event: {event_type}\ndata: {json.dumps(data, default=str)}\n\n"
        for q in queues:
            try:
                q.put_nowait(payload)
            except asyncio.QueueFull:
                pass

    async def subscribe(
        self,
        organization_id: uuid.UUID,
        *,
        heartbeat_seconds: int = 20,
    ) -> AsyncGenerator[str, None]:
        queue: asyncio.Queue[str] = asyncio.Queue(maxsize=100)
        self._channels[organization_id].add(queue)
        try:
            yield f"event: connected\ndata: {json.dumps({'organization_id': str(organization_id)})}\n\n"
            while True:
                try:
                    message = await asyncio.wait_for(queue.get(), timeout=heartbeat_seconds)
                    yield message
                except asyncio.TimeoutError:
                    yield ": heartbeat\n\n"
        finally:
            self._channels[organization_id].discard(queue)
            if not self._channels[organization_id]:
                self._channels.pop(organization_id, None)


realtime_broadcaster = RealtimeBroadcaster()

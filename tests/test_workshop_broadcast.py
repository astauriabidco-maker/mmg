import asyncio

from backend.core.websocket import ConnectionManager


def test_disconnected_screen_does_not_interrupt_other_workshop_screens():
    class Screen:
        def __init__(self, disconnected=False):
            self.disconnected = disconnected
            self.messages = []

        async def send_text(self, message):
            if self.disconnected:
                raise RuntimeError("screen disconnected")
            self.messages.append(message)

    manager = ConnectionManager()
    stale = Screen(disconnected=True)
    active = Screen()
    manager.active_connections = [stale, active]

    asyncio.run(manager.broadcast("refresh"))

    assert active.messages == ["refresh"]
    assert manager.active_connections == [active]
    manager.disconnect(stale)
    assert manager.active_connections == [active]

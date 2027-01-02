from __future__ import annotations

import asyncio
import uuid
from typing import Any, Dict, Optional

from .android_dom_privacy import sanitize_android_inspection_result

SANITIZED_ANDROID_READ_ACTIONS = frozenset({
    "inspect_dom", "observe", "get_page_info",
    "get_text", "find_elements", "get_element_properties",
    "select_option",
})

ALLOWED_ANDROID_ACTIONS = frozenset({
    "navigate",
    "inspect_dom",
    "observe",
    "get_page_info",
    "get_text",
    "find_elements",
    "get_element_properties",
    "select_option",
    "click",
    "type",
    "press",
    "scroll",
    "go_back",
    "go_forward",
    "reload",
})


class AndroidBridgeTransport:
    """Async command queue between the Python agent and Android companion."""

    def __init__(self) -> None:
        self._commands: asyncio.Queue[Dict[str, Any]] = asyncio.Queue()
        self._pending: Dict[str, asyncio.Future] = {}
        self._last_poll_at = 0.0

    async def submit(
        self,
        action: str,
        args: Optional[Dict[str, Any]] = None,
        timeout_sec: float = 45,
    ) -> Dict[str, Any]:
        if not isinstance(action, str) or action not in ALLOWED_ANDROID_ACTIONS:
            raise ValueError("Unsupported Android bridge action")
        if args is not None and not isinstance(args, dict):
            raise ValueError("Bridge command arguments must be an object")

        loop = asyncio.get_running_loop()
        command_id = uuid.uuid4().hex
        future = loop.create_future()

        command = {
            "id": command_id,
            "action": action,
            "args": dict(args or {}),
        }

        self._pending[command_id] = future
        await self._commands.put(command)

        try:
            result = await asyncio.wait_for(
                future,
                timeout=max(1.0, min(float(timeout_sec), 120.0)),
            )
            if action in SANITIZED_ANDROID_READ_ACTIONS:
                return sanitize_android_inspection_result(result)
            return result
        except asyncio.TimeoutError as exc:
            raise TimeoutError(
                f"Android bridge command timed out: {action}"
            ) from exc
        finally:
            self._pending.pop(command_id, None)

    async def next_command(
        self,
        timeout_sec: float = 20,
    ) -> Optional[Dict[str, Any]]:
        loop = asyncio.get_running_loop()
        self._last_poll_at = loop.time()
        deadline = loop.time() + max(0.1, min(float(timeout_sec), 25.0))

        while True:
            remaining = deadline - loop.time()
            if remaining <= 0:
                return None

            try:
                command = await asyncio.wait_for(
                    self._commands.get(),
                    timeout=remaining,
                )
            except asyncio.TimeoutError:
                return None

            if command.get("id") in self._pending:
                return command

    async def wait_for_client(
        self,
        timeout_sec: float = 15,
        max_age_sec: float = 35,
    ) -> bool:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + max(0.1, min(float(timeout_sec), 60.0))
        while loop.time() < deadline:
            last_poll = self._last_poll_at
            if last_poll and loop.time() - last_poll <= max_age_sec:
                return True
            await asyncio.sleep(0.25)
        return False

    async def complete(
        self,
        command_id: str,
        result: Dict[str, Any],
    ) -> bool:
        future = self._pending.get(command_id)

        if future is None or future.done():
            return False

        if not isinstance(result, dict):
            raise ValueError("Bridge result must be a JSON object")

        future.set_result(dict(result))
        return True


ANDROID_BRIDGE_TRANSPORT = AndroidBridgeTransport()

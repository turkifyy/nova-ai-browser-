import asyncio
import unittest

from src.browser.android_bridge_transport import AndroidBridgeTransport


class TestAndroidBridgeTransport(unittest.IsolatedAsyncioTestCase):

    async def test_command_round_trip(self):
        transport = AndroidBridgeTransport()
        sender = asyncio.create_task(
            transport.submit("observe", {"limit": 10}, timeout_sec=3)
        )

        command = await transport.next_command(timeout_sec=1)
        self.assertIsNotNone(command)
        self.assertEqual(command["action"], "observe")
        self.assertEqual(command["args"], {"limit": 10})

        accepted = await transport.complete(
            command["id"],
            {"ok": True, "url": "https://example.com"},
        )
        self.assertTrue(accepted)
        result = await sender
        self.assertTrue(result["ok"])
        self.assertEqual(result["url"], "https://example.com")

    async def test_unknown_command_result_is_rejected(self):
        transport = AndroidBridgeTransport()
        accepted = await transport.complete(
            "unknown-command",
            {"ok": True},
        )
        self.assertFalse(accepted)

    async def test_expired_command_is_not_delivered(self):
        transport = AndroidBridgeTransport()
        sender = asyncio.create_task(
            transport.submit("observe", timeout_sec=1)
        )
        with self.assertRaises(TimeoutError):
            await sender

        command = await transport.next_command(timeout_sec=0.1)
        self.assertIsNone(command)

    async def test_invalid_action_is_rejected(self):
        transport = AndroidBridgeTransport()
        with self.assertRaises(ValueError):
            await transport.submit("")
        with self.assertRaises(ValueError):
            await transport.submit("run_shell")
        with self.assertRaises(ValueError):
            await transport.submit("observe", args=["not", "an", "object"])


    async def test_wait_for_client_detects_polling_companion(self):
        transport = AndroidBridgeTransport()
        waiter = asyncio.create_task(
            transport.wait_for_client(timeout_sec=1)
        )
        await asyncio.sleep(0)
        await transport.next_command(timeout_sec=0.1)
        self.assertTrue(await waiter)


if __name__ == "__main__":
    unittest.main()

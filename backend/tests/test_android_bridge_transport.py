import asyncio
import unittest

from src.browser.android_bridge_transport import (
    SANITIZED_ANDROID_READ_ACTIONS,
    AndroidBridgeTransport,
)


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

    async def test_inspect_dom_action_is_allowed(self):
        transport = AndroidBridgeTransport()
        sender = asyncio.create_task(
            transport.submit("inspect_dom", {}, timeout_sec=3)
        )

        command = await transport.next_command(timeout_sec=1)
        self.assertIsNotNone(command)
        self.assertEqual(command["action"], "inspect_dom")
        self.assertEqual(command["args"], {})

        accepted = await transport.complete(
            command["id"],
            {"ok": True, "title": "Example Domain"},
        )
        self.assertTrue(accepted)

        result = await sender
        self.assertTrue(result["ok"])
        self.assertEqual(result["title"], "Example Domain")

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


    async def test_read_action_result_is_sanitized_before_return(self):
        transport = AndroidBridgeTransport()
        sender = asyncio.create_task(
            transport.submit("get_page_info", timeout_sec=3)
        )
        command = await transport.next_command(timeout_sec=1)
        self.assertIsNotNone(command)
        accepted = await transport.complete(
            command["id"],
            {
                "ok": True,
                "url": "https://example.com/?access_token=private-value",
                "title": "Card 4111 1111 1111 1111",
            },
        )
        self.assertTrue(accepted)
        result = await sender
        self.assertNotIn("private-value", result["url"])
        self.assertIn("%5BREDACTED%5D", result["url"])
        self.assertNotIn("4111 1111 1111 1111", result["title"])

    async def test_every_read_action_sanitizes_sensitive_fields(self):
        read_actions = (
            "inspect_dom",
            "observe",
            "get_page_info",
            "get_text",
            "find_elements",
            "get_element_properties",
            "select_option",
        )
        self.assertEqual(set(read_actions), set(SANITIZED_ANDROID_READ_ACTIONS))

        secret = "private-password-regression-value"
        for action in read_actions:
            with self.subTest(action=action):
                transport = AndroidBridgeTransport()
                sender = asyncio.create_task(
                    transport.submit(action, timeout_sec=3)
                )
                command = await transport.next_command(timeout_sec=1)
                self.assertIsNotNone(command)
                self.assertEqual(command["action"], action)

                accepted = await transport.complete(command["id"], {
                    "ok": True,
                    "fields": [{
                        "tag": "input",
                        "type": "password",
                        "name": "password",
                        "value": secret,
                    }],
                })
                self.assertTrue(accepted)

                result = await sender
                self.assertEqual(
                    result["fields"][0]["value"],
                    "[REDACTED]",
                )
                self.assertNotIn(secret, str(result))

    async def test_sensitive_select_option_result_is_sanitized(self):
        transport = AndroidBridgeTransport()
        sender = asyncio.create_task(
            transport.submit(
                "select_option",
                {"selector": "select[name=iban]", "values": ["private-iban"]},
                timeout_sec=3,
            )
        )
        command = await transport.next_command(timeout_sec=1)
        self.assertEqual(command["action"], "select_option")
        accepted = await transport.complete(command["id"], {
            "ok": True,
            "selector": "select[name=iban]",
            "value": "private-iban",
            "selectedValues": ["private-iban"],
            "selectedOptions": [{
                "text": "Private account",
                "value": "private-iban",
                "selected": True,
                "disabled": False,
            }],
        })
        self.assertTrue(accepted)
        result = await sender
        self.assertEqual(result["value"], "[REDACTED]")
        self.assertEqual(result["selectedValues"], "[REDACTED]")
        self.assertEqual(result["selectedOptions"], "[REDACTED]")

    async def test_safe_select_option_result_is_preserved(self):
        transport = AndroidBridgeTransport()
        sender = asyncio.create_task(
            transport.submit(
                "select_option",
                {"selector": "select[name=country]", "values": ["MA"]},
                timeout_sec=3,
            )
        )
        command = await transport.next_command(timeout_sec=1)
        accepted = await transport.complete(command["id"], {
            "ok": True,
            "selector": "select[name=country]",
            "value": "MA",
            "selectedValues": ["MA"],
            "selectedOptions": [{"text": "Morocco", "value": "MA"}],
        })
        self.assertTrue(accepted)
        result = await sender
        self.assertEqual(result["value"], "MA")
        self.assertEqual(result["selectedValues"], ["MA"])
        self.assertEqual(result["selectedOptions"][0]["text"], "Morocco")

    async def test_interaction_result_is_not_sanitized(self):
        transport = AndroidBridgeTransport()
        sender = asyncio.create_task(
            transport.submit("click", {"selector": "#pay"}, timeout_sec=3)
        )
        command = await transport.next_command(timeout_sec=1)
        self.assertIsNotNone(command)
        raw_result = {"ok": True, "value": "4111 1111 1111 1111"}
        accepted = await transport.complete(command["id"], raw_result)
        self.assertTrue(accepted)
        self.assertEqual(await sender, raw_result)


if __name__ == "__main__":
    unittest.main()

import os
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
import nova_api


TOKEN = "nova-android-api-test-owner-token"


class TestAndroidBridgeInspectAPI(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(nova_api.app)

    def env(self):
        return patch.dict(os.environ, {
            "NOVA_OWNER_TOKEN": TOKEN,
            "NOVA_ALLOW_LOCALHOST_UNAUTH": "false",
        })

    def headers(self):
        return {"Authorization": "Bearer " + TOKEN}

    def test_owner_authentication_is_required(self):
        with self.env():
            missing = self.client.post("/api/android-bridge/inspect")
            invalid = self.client.post(
                "/api/android-bridge/inspect",
                headers={"Authorization": "Bearer wrong-token"},
            )
        self.assertEqual(missing.status_code, 401)
        self.assertEqual(invalid.status_code, 403)

    def test_unconfigured_owner_token_is_rejected(self):
        with patch.dict(os.environ, {
            "NOVA_OWNER_TOKEN": "",
            "NOVA_ALLOW_LOCALHOST_UNAUTH": "false",
        }):
            response = self.client.post(
                "/api/android-bridge/inspect",
                headers=self.headers(),
            )
        self.assertEqual(response.status_code, 503)

    def test_disconnected_android_bridge_is_reported(self):
        with self.env():
            with patch.object(
                nova_api.ANDROID_BRIDGE_TRANSPORT,
                "wait_for_client",
                new=AsyncMock(return_value=False),
            ):
                response = self.client.post(
                    "/api/android-bridge/inspect",
                    headers=self.headers(),
                )
        self.assertEqual(response.status_code, 503)

    def test_sensitive_dom_values_are_redacted_in_api_response(self):
        payload = {
            "ok": True,
            "url": "https://dom-user:dom-pass@example.com/?session_id=private-session",
            "fields": [
                {"tag": "input", "type": "password", "name": "password",
                 "value": "private-password"},
                {"tag": "input", "id": "cc-number", "name": "cc-number",
                 "autocomplete": "cc-number", "value": "4242424242424242"},
                {"tag": "input", "id": "ssn", "name": "ssn",
                 "value": "123-45-6789"},
                {"tag": "input", "id": "dob", "name": "dob",
                 "autocomplete": "bday", "value": "1990-01-01"},
            ],
            "body_excerpt": "Private SSN 123-45-6789",
        }

        with self.env():
            with patch.object(
                nova_api.ANDROID_BRIDGE_TRANSPORT,
                "wait_for_client",
                new=AsyncMock(return_value=True),
            ):
                with patch.object(
                    nova_api.ANDROID_BRIDGE_TRANSPORT,
                    "submit",
                    new=AsyncMock(return_value=payload),
                ) as submit:
                    response = self.client.post(
                        "/api/android-bridge/inspect",
                        headers=self.headers(),
                    )

        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result["ok"], True)
        self.assertEqual(result["fields_count"], 4)
        self.assertNotIn("fields", result)
        self.assertNotIn("body_excerpt", result)
        self.assertNotIn("url", result)
        self.assertNotIn("title", result)
        for secret in (
            "dom-user", "dom-pass", "private-session",
            "private-password", "4242424242424242",
            "123-45-6789", "1990-01-01",
        ):
            self.assertNotIn(secret, response.text)

        submit.assert_awaited_once_with("inspect_dom", {}, timeout_sec=12.0)

    def test_bridge_timeout_returns_504(self):
        with self.env():
            with patch.object(
                nova_api.ANDROID_BRIDGE_TRANSPORT,
                "wait_for_client",
                new=AsyncMock(return_value=True),
            ):
                with patch.object(
                    nova_api.ANDROID_BRIDGE_TRANSPORT,
                    "submit",
                    new=AsyncMock(side_effect=TimeoutError("test timeout")),
                ):
                    response = self.client.post(
                        "/api/android-bridge/inspect",
                        headers=self.headers(),
                    )
        self.assertEqual(response.status_code, 504)

    def test_legacy_companion_fallback_is_sanitized(self):
        results = [
            {"ok": False, "error": "Unsupported Android bridge action"},
            {
                "ok": True,
                "url": "https://example.com/?session_id=legacy-private",
                "title": "Legacy page",
                "readyState": "complete",
                "text": "SSN 123-45-6789",
            },
            {
                "ok": True,
                "elements": [{"tag": "h1", "text": "Welcome"}],
                "count": 1,
            },
            {
                "ok": True,
                "elements": [{
                    "tag": "input",
                    "type": "password",
                    "text": "legacy-private-password",
                }],
                "count": 1,
            },
        ]

        with self.env():
            with patch.object(
                nova_api.ANDROID_BRIDGE_TRANSPORT,
                "wait_for_client",
                new=AsyncMock(return_value=True),
            ):
                with patch.object(
                    nova_api.ANDROID_BRIDGE_TRANSPORT,
                    "submit",
                    new=AsyncMock(side_effect=results),
                ) as submit:
                    response = self.client.post(
                        "/api/android-bridge/inspect",
                        headers=self.headers(),
                    )

        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(
            result["inspection_mode"],
            "legacy_android_dom_fallback",
        )
        self.assertEqual(result["headings_count"], 1)
        self.assertNotIn("headings", result)
        self.assertNotIn("url", result)
        self.assertNotIn("title", result)
        self.assertNotIn("body_excerpt", result)
        for secret in (
            "legacy-private", "123-45-6789",
            "legacy-private-password",
        ):
            self.assertNotIn(secret, response.text)
        self.assertEqual(submit.await_count, 4)


    def test_oversized_dom_inspection_result_returns_413(self):
        payload = {
            "ok": True,
            "body_excerpt": "x" * (256 * 1024),
        }

        with self.env():
            with patch.object(
                nova_api.ANDROID_BRIDGE_TRANSPORT,
                "wait_for_client",
                new=AsyncMock(return_value=True),
            ):
                with patch.object(
                    nova_api.ANDROID_BRIDGE_TRANSPORT,
                    "submit",
                    new=AsyncMock(return_value=payload),
                ):
                    response = self.client.post(
                        "/api/android-bridge/inspect",
                        headers=self.headers(),
                    )

        self.assertEqual(response.status_code, 413)


if __name__ == "__main__":
    unittest.main()

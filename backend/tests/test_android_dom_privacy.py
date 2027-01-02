import unittest

from src.browser.android_dom_privacy import (
    sanitize_android_inspection_result,
    sanitize_android_url,
)


class TestAndroidDomPrivacy(unittest.TestCase):
    def test_url_credentials_are_removed(self):
        self.assertEqual(
            sanitize_android_url("https://user:pass@example.com/path"),
            "https://example.com/path",
        )

    def test_sensitive_query_parameters_are_redacted(self):
        result = sanitize_android_url(
            "https://example.com/callback?access_token=abc&theme=dark#private"
        )
        self.assertIn("access_token=%5BREDACTED%5D", result)
        self.assertIn("theme=dark", result)
        self.assertNotIn("abc", result)
        self.assertNotIn("private", result)

    def test_non_http_urls_are_rejected(self):
        self.assertEqual(sanitize_android_url("javascript:alert(1)"), "")

    def test_sensitive_form_fields_are_redacted(self):
        payload = {
            "forms": [{
                "fields": [{
                    "tag": "input",
                    "type": "text",
                    "name": "cc-number",
                    "id": "payment-card",
                    "placeholder": "4111111111111111",
                    "text": "4111111111111111",
                    "autocomplete": "cc-number",
                }]
            }]
        }
        result = sanitize_android_inspection_result(payload)
        field = result["forms"][0]["fields"][0]
        for key in ("name", "id", "placeholder", "text"):
            self.assertEqual(field[key], "[REDACTED]")

    def test_password_and_textarea_fields_are_redacted(self):
        payload = {
            "fields": [
                {"tag": "input", "type": "password", "value": "secret"},
                {"tag": "textarea", "text": "private note"},
            ]
        }
        result = sanitize_android_inspection_result(payload)
        self.assertEqual(result["fields"][0]["value"], "[REDACTED]")
        self.assertEqual(result["fields"][1]["text"], "[REDACTED]")

    def test_sensitive_json_keys_are_redacted(self):
        payload = {"password": "private-pass", "access_token": "private-token", "secret": "private-secret", "safe_label": "visible"}
        result = sanitize_android_inspection_result(payload)
        self.assertEqual(result["password"], "[REDACTED]")
        self.assertEqual(result["access_token"], "[REDACTED]")
        self.assertEqual(result["secret"], "[REDACTED]")
        self.assertEqual(result["safe_label"], "visible")

    def test_sensitive_field_redacts_all_value_metadata(self):
        payload = {"fields": [{
            "tag": "input",
            "name": "password",
            "value": "secret",
            "defaultValue": "default-secret",
            "innerText": "private text",
            "textContent": "private content",
            "attributes": {"value": "attribute-secret"},
            "properties": {"value": "property-secret"},
        }]}
        field = sanitize_android_inspection_result(payload)["fields"][0]
        for key in ("value", "defaultValue", "innerText", "textContent", "attributes"):
            self.assertEqual(field[key], "[REDACTED]")
        self.assertIsInstance(field["properties"], dict)
        self.assertEqual(field["properties"]["value"], "[REDACTED]")

    def test_safe_fields_are_preserved(self):
        payload = {
            "fields": [{
                "tag": "input",
                "type": "text",
                "name": "search",
                "placeholder": "Search products",
            }]
        }
        result = sanitize_android_inspection_result(payload)
        self.assertEqual(
            result["fields"][0]["placeholder"],
            "Search products",
        )

    def test_nested_links_are_sanitized(self):
        payload = {
            "links": [{
                "url": "https://example.com/?session_id=hidden",
            }]
        }
        result = sanitize_android_inspection_result(payload)
        self.assertNotIn("hidden", result["links"][0]["url"])
        self.assertIn("%5BREDACTED%5D", result["links"][0]["url"])


    def test_free_text_and_nested_headings_are_redacted(self):
        from src.browser.android_dom_privacy import sanitize_android_inspection_result

        result = sanitize_android_inspection_result({
            "title": "Test 4111111111111111",
            "body_excerpt": "SSN 123-45-6789; ordinary text stays visible.",
            "headings": ["Card 4111 1111 1111 1111", "Welcome"],
        })
        self.assertNotIn("4111111111111111", result["title"])
        self.assertNotIn("123-45-6789", result["body_excerpt"])
        self.assertIn("ordinary text stays visible", result["body_excerpt"])
        self.assertNotIn("4111 1111 1111 1111", result["headings"][0])
        self.assertEqual(result["headings"][1], "Welcome")

    def test_nested_element_properties_redact_sensitive_value(self):
        payload = {
            "ok": True,
            "tag": "input",
            "selector": "#payment-card-number",
            "properties": {
                "type": "text",
                "name": "payment_card_number",
                "value": "private-card-data",
            },
        }
        result = sanitize_android_inspection_result(payload)
        self.assertEqual(result["properties"]["value"], "[REDACTED]")
        self.assertEqual(result["properties"]["name"], "[REDACTED]")
    def test_payment_ssn_and_birth_date_fields_are_redacted(self):
        payload = {
            "fields": [
                {
                    "tag": "input", "type": "text",
                    "id": "cc-number", "name": "cc-number",
                    "autocomplete": "cc-number",
                    "value": "4242424242424242",
                },
                {
                    "tag": "input", "type": "text",
                    "id": "ssn", "name": "ssn",
                    "value": "000-00-0000",
                },
                {
                    "tag": "input", "type": "text",
                    "id": "dob", "name": "dob",
                    "autocomplete": "bday",
                    "value": "1990-01-01",
                },
                {
                    "tag": "input", "type": "text",
                    "id": "profile-field", "name": "profile-field",
                    "autocomplete": "bday",
                    "value": "1988-12-31",
                },
            ]
        }

        result = sanitize_android_inspection_result(payload)
        self.assertEqual(
            [field["value"] for field in result["fields"]],
            ["[REDACTED]"] * 4,
        )

    def test_identity_and_bank_fields_are_redacted(self):
        payload = {"fields": [
            {"tag": "input", "name": "passport_number", "value": "P1234567"},
            {"tag": "input", "name": "national_id", "value": "ID-PRIVATE"},
            {"tag": "input", "name": "tax_id", "value": "TAX-PRIVATE"},
            {"tag": "input", "name": "iban", "value": "MA000000000000000000000000"},
        ]}; result=sanitize_android_inspection_result(payload); self.assertTrue(all(x["value"] == "[REDACTED]" for x in result["fields"]))

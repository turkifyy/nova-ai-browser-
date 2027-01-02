from __future__ import annotations

import re
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit


_SENSITIVE_MARKERS = (
    "password", "passwd", "token", "secret", "auth", "session",
    "credential", "signature", "csrf", "api_key", "api-key",
    "cc-number", "cc-csc", "cc-cvc", "card-number", "cardnumber",
    "cvv", "cvc", "security-code", "social-security", "ssn",
    "bank-account", "account-number", "routing-number",
    "one-time-code", "otp",
    "passport", "national-id", "nationalid",
    "tax-id", "taxid", "iban", "swift-code", "bic",
    "date-of-birth", "birth-date", "dob",
)

_SENSITIVE_AUTOCOMPLETE = {
    "current-password", "new-password", "one-time-code",
    "cc-number", "cc-exp", "cc-exp-month", "cc-exp-year",
    "cc-csc", "bday", "bday-day", "bday-month", "bday-year",
    "transaction-amount",
}


def _contains_sensitive_marker(value: Any) -> bool:
    text = str(value or "").lower()
    compact = re.sub(r"[^a-z0-9]+", "-", text)
    return any(marker in text or marker in compact for marker in _SENSITIVE_MARKERS)


def _luhn_valid(number: str) -> bool:
    digits = [int(char) for char in number if char.isdigit()]
    if not 13 <= len(digits) <= 19:
        return False
    total = 0
    parity = len(digits) % 2
    for index, digit in enumerate(digits):
        if index % 2 == parity:
            digit *= 2
            if digit > 9:
                digit -= 9
        total += digit
    return total % 10 == 0


def _redact_sensitive_text(value: str) -> str:
    value = re.sub(
        r"(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)",
        "[REDACTED]",
        value,
    )

    pattern = re.compile(r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)")

    def redact_card(match: re.Match[str]) -> str:
        candidate = match.group(0)
        return "[REDACTED]" if _luhn_valid(candidate) else candidate

    return pattern.sub(redact_card, value)


def _is_sensitive_field(item: dict[str, Any]) -> bool:
    properties = item.get("properties")
    nested = properties if isinstance(properties, dict) else {}
    tag = str(item.get("tag", item.get("tagName", ""))).lower()
    field_type = str(item.get("type", nested.get("type", ""))).lower()
    autocomplete = str(
        item.get("autocomplete", nested.get("autocomplete", ""))
    ).lower().split()

    if tag == "textarea" or field_type == "password":
        return True
    if any(token in _SENSITIVE_AUTOCOMPLETE for token in autocomplete):
        return True

    identity = " ".join(
        str(item.get(key, nested.get(key, "")) or "")
        for key in ("name", "id", "placeholder", "selector", "ariaLabel")
    )
    return _contains_sensitive_marker(identity)


def sanitize_android_url(raw: Any) -> str:
    try:
        parts = urlsplit(str(raw or ""))
        if parts.scheme.lower() not in {"http", "https"} or not parts.hostname:
            return ""

        host = parts.hostname
        if ":" in host and not host.startswith("["):
            host = f"[{host}]"
        if parts.port:
            host = f"{host}:{parts.port}"

        query = [
            (
                key,
                "[REDACTED]" if _contains_sensitive_marker(key) else value,
            )
            for key, value in parse_qsl(parts.query, keep_blank_values=True)
        ]
        return urlunsplit((
            parts.scheme.lower(),
            host,
            parts.path,
            urlencode(query),
            "",
        ))[:1000]
    except (TypeError, ValueError):
        return ""


def sanitize_android_inspection_result(value: Any) -> Any:
    if isinstance(value, str):
        return _redact_sensitive_text(value)

    if isinstance(value, list):
        return [sanitize_android_inspection_result(item) for item in value]

    if not isinstance(value, dict):
        return value

    sensitive_field = _is_sensitive_field(value)
    result: dict[str, Any] = {}

    for key, item in value.items():
        normalized = str(key).lower()

        if _contains_sensitive_marker(normalized):
            result[key] = "[REDACTED]"
        elif normalized in {"url", "href", "action"} and isinstance(item, str):
            result[key] = sanitize_android_url(item)
        elif sensitive_field and normalized == "properties" and isinstance(item, dict):
            result[key] = {
                child_key: (
                    "[REDACTED]"
                    if _contains_sensitive_marker(str(child_key).lower())
                    or str(child_key).lower() in {
                        "value", "text", "placeholder", "name", "id",
                        "defaultvalue", "currentvalue", "innervalue",
                        "innertext", "textcontent", "innerhtml", "outerhtml",
                        "html", "content", "checked",
                    }
                    else sanitize_android_inspection_result(child_value)
                )
                for child_key, child_value in item.items()
            }
        elif sensitive_field and normalized in {
            "value", "text", "placeholder", "name", "id",
            "defaultvalue", "currentvalue", "innervalue",
            "innertext", "textcontent", "innerhtml", "outerhtml",
            "html", "content", "checked", "attributes",
            "selectedvalues", "selectedoptions",
        }:
            result[key] = "[REDACTED]"
        elif isinstance(item, str) and normalized in {
            "title", "body_excerpt", "text", "heading", "arialabel", "aria_label"
        }:
            result[key] = _redact_sensitive_text(item)
        else:
            result[key] = sanitize_android_inspection_result(item)

    return result

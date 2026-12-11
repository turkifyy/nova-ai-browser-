"""
NOVA AI Browser utility helpers.
Screenshot encoding (encode_image) and recording/trace file lookup (get_latest_files)
have been intentionally removed to enforce zero visual storage.
"""

from typing import Optional


def truncate_text(value: Optional[str], max_length: int = 4000) -> str:
    if not value:
        return ""
    if len(value) <= max_length:
        return value
    return value[:max_length] + "... [truncated]"

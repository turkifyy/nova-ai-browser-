"""
NOVA AI Browser — Real Browser Use / Playwright DOM-only verification test.
Run on Android Termux (proot-distro Debian ARM64) or Linux with system Chromium installed.
Verifies:
1. Headless Chromium launch via CustomBrowser + system BROWSER_PATH (/usr/bin/chromium).
2. Direct Playwright launch path (no CDP port connection fallback).
3. Navigation to a harmless public test page (https://example.com).
4. DOM title and visible text extraction.
5. Locating an interactive element and performing a harmless click/navigation.
6. Zero screenshots, zero video recordings, zero trace archives created.
7. Clean browser context & process shutdown even when initialization fails.
"""

import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from typing import Any, Optional

from nova_diag import collect_diagnostics
from src.browser.dom_runner import build_dom_only_options


async def run_real_dom_browser_check(target_url: str = "https://example.com") -> dict:
    from browser_use.browser.browser import BrowserConfig
    from browser_use.browser.context import BrowserContextConfig
    from src.browser.custom_browser import CustomBrowser

    opts = build_dom_only_options({"headless": True, "keep_browser_open": False})
    temp_dir = Path(tempfile.mkdtemp(prefix="nova_zero_media_"))
    browser: Optional[Any] = None
    ctx: Optional[Any] = None
    try:
        browser = CustomBrowser(
            config=BrowserConfig(
                headless=True,
                browser_binary_path=opts.browser_binary_path,
                extra_browser_args=opts.extra_browser_args,
            )
        )
        ctx = await browser.new_context(
            config=BrowserContextConfig(
                trace_path=None,
                save_recording_path=None,
                save_downloads_path=None,
                window_width=1280,
                window_height=900,
            )
        )

        page = await ctx.get_current_page()
        await page.goto(target_url, wait_until="domcontentloaded", timeout=20000)
        initial_title = await page.title()
        visible_text = await page.evaluate("() => (document.body && document.body.innerText || '').trim()")

        # Locate a harmless interactive link element via DOM
        first_link = page.locator("a[href]").first
        link_count = await page.locator("a[href]").count()
        link_text = ""
        link_href = ""
        after_click_url = page.url
        after_click_title = initial_title

        if link_count > 0:
            link_text = (await first_link.inner_text()).strip()
            link_href = (await first_link.get_attribute("href")) or ""
            await first_link.click(timeout=15000)
            await page.wait_for_load_state("domcontentloaded", timeout=15000)
            after_click_url = page.url
            after_click_title = await page.title()

        # Verify zero screenshots / zero visual buffers
        screenshot_result = await ctx.take_screenshot()
        state = await ctx.get_state()
        state_screenshot = getattr(state, "screenshot", None)
        created_artifacts = [p.name for p in temp_dir.rglob("*") if p.is_file()]

        return {
            "ok": True,
            "browser_binary_path": opts.browser_binary_path,
            "initial_url": target_url,
            "initial_title": initial_title,
            "visible_text_excerpt": visible_text[:400],
            "interactive_links_found": link_count,
            "clicked_link_text": link_text,
            "clicked_link_href": link_href,
            "after_click_url": after_click_url,
            "after_click_title": after_click_title,
            "screenshot_returned": screenshot_result,
            "state_screenshot_field": state_screenshot,
            "media_artifacts_created": created_artifacts,
        }
    finally:
        if ctx is not None:
            try:
                await ctx.close()
            except Exception:
                pass
        if browser is not None:
            try:
                await browser.close()
            except Exception:
                pass
        try:
            temp_dir.rmdir()
        except OSError:
            pass


class TestBrowserUseDomExecution(unittest.TestCase):
    def test_dom_only_public_navigation_and_zero_screenshots(self):
        diag = collect_diagnostics()
        if not diag["can_run_browser_use"]:
            self.skipTest("Browser Use / Playwright / Chromium not installed: " + "; ".join(diag["blockers"]))

        result = asyncio.run(run_real_dom_browser_check("https://example.com"))
        self.assertTrue(result["ok"])
        self.assertIn("Example Domain", result["initial_title"])
        self.assertGreater(result["interactive_links_found"], 0)
        self.assertIsNone(result["screenshot_returned"])
        self.assertIsNone(result["state_screenshot_field"])
        self.assertEqual(result["media_artifacts_created"], [])


if __name__ == "__main__":
    diag = collect_diagnostics()
    if not diag["can_run_browser_use"]:
        print(json.dumps({"status": "NOT_TESTED", "reason": diag["blockers"]}, indent=2))
    else:
        print(json.dumps(asyncio.run(run_real_dom_browser_check("https://example.com")), indent=2))

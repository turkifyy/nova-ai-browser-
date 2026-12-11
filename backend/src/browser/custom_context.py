import json
import logging
import os

from browser_use.browser.browser import Browser, IN_DOCKER
from browser_use.browser.context import BrowserContext, BrowserContextConfig
from playwright.async_api import Browser as PlaywrightBrowser
from playwright.async_api import BrowserContext as PlaywrightBrowserContext
from typing import Optional
from browser_use.browser.context import BrowserContextState

logger = logging.getLogger(__name__)


class CustomBrowserContext(BrowserContext):
    def __init__(
            self,
            browser: 'Browser',
            config: BrowserContextConfig | None = None,
            state: Optional[BrowserContextState] = None,
    ):
        super(CustomBrowserContext, self).__init__(browser=browser, config=config, state=state)

    async def take_screenshot(self, full_page: bool = False) -> Optional[str]:
        """
        NOVA AI Browser: Hard-disabled screenshot capture.
        Returns None even if internal browser-use 0.1.48 routines invoke take_screenshot(),
        preventing Playwright from capturing or buffering visual image data.
        """
        return None

    async def get_state(self, cache_clickable_elements_hashes: bool = False):
        """
        Preserve DOM & accessibility tree extraction while ensuring no screenshot
        payload is retained or passed to the LLM.
        """
        state = await super().get_state(cache_clickable_elements_hashes=cache_clickable_elements_hashes)
        if state is not None and hasattr(state, 'screenshot'):
            state.screenshot = None
        return state



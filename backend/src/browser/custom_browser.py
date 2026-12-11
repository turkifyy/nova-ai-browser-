import logging
import socket

from browser_use.browser.browser import Browser, BrowserConfig, IN_DOCKER
from browser_use.browser.chrome import (
    CHROME_ARGS,
    CHROME_DETERMINISTIC_RENDERING_ARGS,
    CHROME_DISABLE_SECURITY_ARGS,
    CHROME_DOCKER_ARGS,
    CHROME_HEADLESS_ARGS,
)
from browser_use.browser.context import BrowserContextConfig
from browser_use.browser.utils.screen_resolution import get_screen_resolution, get_window_adjustments
from playwright.async_api import Browser as PlaywrightBrowser
from playwright.async_api import Playwright

from .custom_context import CustomBrowserContext

logger = logging.getLogger(__name__)


class CustomBrowser(Browser):
    def __init__(self, config: BrowserConfig | None = None):
        if config is None:
            config = BrowserConfig(headless=True)
        elif 'headless' not in config.model_fields_set:
            config.headless = True
        super().__init__(config=config)

    async def new_context(self, config: BrowserContextConfig | None = None) -> CustomBrowserContext:
        """Create a DOM-only browser context with visual capture, recordings, and traces disabled."""
        browser_config = self.config.model_dump() if self.config else {}
        context_config = config.model_dump() if config else {}
        merged_config = {**browser_config, **context_config}
        merged_config['trace_path'] = None
        merged_config['save_recording_path'] = None
        merged_config['save_downloads_path'] = None
        merged_config['save_har_path'] = None
        return CustomBrowserContext(config=BrowserContextConfig(**merged_config), browser=self)

    async def _setup_browser(self, playwright: Playwright) -> PlaywrightBrowser:
        """
        Route browser initialization explicitly:
        1. Use remote CDP if cdp_url is explicitly configured.
        2. Use remote WSS if wss_url is explicitly configured.
        3. Otherwise always use NOVA's direct Playwright launch (_setup_builtin_browser)
           with executable_path=self.config.browser_binary_path, bypassing
           Browser._setup_user_provided_browser() CDP subprocess launching.
        """
        try:
            if self.config.cdp_url:
                return await self._setup_remote_cdp_browser(playwright)
            if self.config.wss_url:
                return await self._setup_remote_wss_browser(playwright)
            return await self._setup_builtin_browser(playwright)
        except Exception as e:
            logger.error(f'Failed to initialize Playwright browser: {e}')
            raise

    async def _setup_builtin_browser(self, playwright: Playwright) -> PlaywrightBrowser:
        """Sets up and returns a Playwright Browser instance optimized for headless/DOM-only and Android ARM64."""
        if (
            not self.config.headless
            and hasattr(self.config, 'new_context_config')
            and hasattr(self.config.new_context_config, 'window_width')
            and hasattr(self.config.new_context_config, 'window_height')
        ):
            screen_size = {
                'width': self.config.new_context_config.window_width,
                'height': self.config.new_context_config.window_height,
            }
            offset_x, offset_y = get_window_adjustments()
        elif self.config.headless:
            screen_size = {'width': 1280, 'height': 900}
            offset_x, offset_y = 0, 0
        else:
            screen_size = get_screen_resolution()
            offset_x, offset_y = get_window_adjustments()

        android_or_headless_args = [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
        ]

        chrome_args = {
            *CHROME_ARGS,
            *(CHROME_DOCKER_ARGS if IN_DOCKER else []),
            *(CHROME_HEADLESS_ARGS if self.config.headless else []),
            *(CHROME_DISABLE_SECURITY_ARGS if self.config.disable_security else []),
            *(CHROME_DETERMINISTIC_RENDERING_ARGS if self.config.deterministic_rendering else []),
            *android_or_headless_args,
            f'--window-position={offset_x},{offset_y}',
            f'--window-size={screen_size["width"]},{screen_size["height"]}',
            *self.config.extra_browser_args,
        }

        if self.config.chrome_remote_debugging_port:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                if s.connect_ex(('localhost', self.config.chrome_remote_debugging_port)) != 0:
                    chrome_args.add(f'--remote-debugging-port={self.config.chrome_remote_debugging_port}')

        browser_class = getattr(playwright, self.config.browser_class)
        args = {
            'chromium': list(chrome_args),
            'firefox': [
                *{
                    '-no-remote',
                    *self.config.extra_browser_args,
                }
            ],
            'webkit': [
                *{
                    '--no-startup-window',
                    *self.config.extra_browser_args,
                }
            ],
        }

        launch_kwargs = dict(
            headless=self.config.headless,
            args=args[self.config.browser_class],
            proxy=self.config.proxy.model_dump() if self.config.proxy else None,
            handle_sigterm=False,
            handle_sigint=False,
        )
        if self.config.browser_binary_path:
            launch_kwargs['executable_path'] = self.config.browser_binary_path
        elif self.config.browser_class == 'chromium':
            launch_kwargs['channel'] = 'chromium'

        browser = await browser_class.launch(**launch_kwargs)
        return browser

    async def close(self):
        """Close Playwright browser and stop Playwright cleanly even after partial initialization failure."""
        if self.config.keep_alive:
            return
        try:
            if getattr(self, 'playwright_browser', None) is not None:
                try:
                    await self.playwright_browser.close()
                except Exception as e:
                    logger.debug(f'Failed to close playwright_browser cleanly: {e}')
                finally:
                    self.playwright_browser = None
        finally:
            try:
                if getattr(self, 'playwright', None) is not None:
                    try:
                        await self.playwright.stop()
                    except Exception as e:
                        logger.debug(f'Failed to stop playwright cleanly: {e}')
                    finally:
                        self.playwright = None
            finally:
                chrome_proc = getattr(self, '_chrome_subprocess', None)
                if chrome_proc is not None:
                    try:
                        for proc in chrome_proc.children(recursive=True):
                            proc.kill()
                        chrome_proc.kill()
                    except Exception as e:
                        logger.debug(f'Failed to terminate chrome subprocess: {e}')
                    finally:
                        self._chrome_subprocess = None
                try:
                    await self.cleanup_httpx_clients()
                except Exception as e:
                    logger.debug(f'Failed to cleanup httpx clients: {e}')

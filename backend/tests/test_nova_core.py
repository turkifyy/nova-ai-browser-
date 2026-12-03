"""
NOVA AI Browser — Core Unit Tests (Python stdlib unittest).
Runs without browser-use/playwright installed so all core safety, DOM-only defaults,
diagnostics schema, GitHub branch guards, and unified diff patch logic can be verified anywhere.
"""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from nova_diag import collect_diagnostics
from src.browser.dom_runner import build_dom_only_options
from src.integrations.github_client import ProtectedBranchError, _ensure_safe_branch
from src.patches import patch_manager
from src.utils import config as llm_config


BACKEND_ROOT = Path(__file__).resolve().parents[1]


class TestPhaseABZeroScreenshotsAndDomDefaults(unittest.TestCase):
    def test_dom_only_options_cannot_enable_vision_or_recordings(self):
        opts = build_dom_only_options(
            {
                "use_vision": True,
                "trace_path": "/tmp/trace.zip",
                "save_recording_path": "/tmp/video",
                "save_downloads_path": "/tmp/dl",
                "generate_gif": True,
                "headless": True,
            }
        )
        self.assertFalse(opts.use_vision)
        self.assertIsNone(opts.trace_path)
        self.assertIsNone(opts.save_recording_path)
        self.assertIsNone(opts.save_downloads_path)
        self.assertFalse(opts.generate_gif)
        self.assertTrue(opts.headless)

    def test_custom_context_hard_disables_screenshots(self):
        src = (BACKEND_ROOT / "src" / "browser" / "custom_context.py").read_text(encoding="utf-8")
        self.assertIn("async def take_screenshot", src)
        self.assertIn("return None", src)
        self.assertIn("state.screenshot = None", src)

    def test_browser_use_agent_removed_gif_generation(self):
        src = (BACKEND_ROOT / "src" / "agent" / "browser_use" / "browser_use_agent.py").read_text(encoding="utf-8")
        self.assertNotIn("create_history_gif", src)
        self.assertNotIn("generate_gif(", src)

    def test_webui_removed_screenshot_streaming_and_recording_dirs(self):
        src = (BACKEND_ROOT / "src" / "webui" / "components" / "browser_use_agent_tab.py").read_text(encoding="utf-8")
        self.assertNotIn("data:image/png;base64", src)
        self.assertNotIn("recording_gif", src)
        self.assertNotIn("take_screenshot", src)
        self.assertIn("save_recording_path=None", src)
        self.assertIn("trace_path=None", src)


class TestDiagnostics(unittest.TestCase):
    def test_diagnostics_schema_is_honest(self):
        diag = collect_diagnostics()
        self.assertIn(diag["status"], ("ready", "blocked"))
        self.assertTrue(diag["screenshots_disabled"])
        self.assertTrue(diag["recordings_disabled"])
        self.assertIn("platform", diag)
        self.assertIn("dependencies", diag)
        if diag["dependencies"]["missing_packages"]:
            self.assertFalse(diag["can_run_browser_use"])
            self.assertEqual(diag["status"], "blocked")

    def test_android_debian_proot_consistency(self):
        repo_root = BACKEND_ROOT.parent
        setup_sh = (BACKEND_ROOT / "scripts" / "termux_setup.sh").read_text(encoding="utf-8")
        diag_py = (BACKEND_ROOT / "nova_diag.py").read_text(encoding="utf-8")
        readme_md = (repo_root / "README.md").read_text(encoding="utf-8")

        self.assertIn("proot-distro install debian", setup_sh)
        self.assertIn("--shared-home", setup_sh)
        self.assertIn(r"""proot-distro login --shared-home debian -- bash -lc 'bash \"\$HOME/""", setup_sh)
        self.assertIn(".nova-requirements.sha256", setup_sh)
        self.assertNotIn("--termux-home", setup_sh)
        self.assertNotIn("proot-distro install ubuntu", setup_sh)
        self.assertNotIn("chromium-browser || true", setup_sh)

        self.assertIn("Debian ARM64", diag_py)
        self.assertIn("--shared-home debian", diag_py)
        self.assertNotIn("--termux-home", diag_py)
        self.assertNotIn("Ubuntu ARM64", diag_py)

        self.assertIn("Debian ARM64", readme_md)
        self.assertIn(
            "proot-distro login --shared-home debian -- bash -lc 'bash \"$HOME/nova-ai-browser-/backend/scripts/termux_setup.sh\"'",
            readme_md,
        )
        self.assertIn("$HOME/nova-ai-browser-/backend", readme_md)
        self.assertNotIn("--termux-home", readme_md)
        self.assertNotIn("Ubuntu", readme_md)


class TestProvidersCatalog(unittest.TestCase):
    def test_all_14_providers_present_with_metadata(self):
        expected = {
            "google",
            "anthropic",
            "openai",
            "deepseek",
            "ollama",
            "azure_openai",
            "mistral",
            "grok",
            "alibaba",
            "moonshot",
            "unbound",
            "siliconflow",
            "ibm",
            "modelscope",
        }
        self.assertEqual(set(llm_config.PROVIDER_DISPLAY_NAMES.keys()), expected)
        self.assertEqual(set(llm_config.PROVIDER_METADATA.keys()), expected)


class TestGitHubSafetyGuards(unittest.TestCase):
    def test_blocks_main_master_and_force_push(self):
        with self.assertRaises(ProtectedBranchError):
            _ensure_safe_branch("main")
        with self.assertRaises(ProtectedBranchError):
            _ensure_safe_branch("master")
        with self.assertRaises(ProtectedBranchError):
            _ensure_safe_branch("feature/ok", force=True)
        _ensure_safe_branch("feature/safe-branch", force=False)


class TestPatchManager(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="nova_patch_test_")
        (Path(self.tmpdir) / "app.txt").write_text("line1\nline2\nline3\n", encoding="utf-8")
        (Path(self.tmpdir) / ".env").write_text("SECRET=123\n", encoding="utf-8")

    def tearDown(self):
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def test_blocks_path_traversal_and_env_files(self):
        with self.assertRaises(patch_manager.PatchValidationError):
            patch_manager.resolve_safe_path(self.tmpdir, "../etc/passwd")
        with self.assertRaises(patch_manager.PatchValidationError):
            patch_manager.resolve_safe_path(self.tmpdir, ".env")

    def test_unified_diff_preview_requires_approval_then_applies(self):
        diff = patch_manager.generate_unified_diff("app.txt", "line1\nline2\nline3\n", "line1\nline2_edited\nline3\n")
        preview = patch_manager.preview_patch(self.tmpdir, diff)
        self.assertTrue(preview["valid"])
        self.assertEqual(preview["total_additions"], 1)
        self.assertEqual(preview["total_deletions"], 1)

        with self.assertRaises(patch_manager.PatchValidationError):
            patch_manager.apply_patch(self.tmpdir, diff, approved=False)

        applied = patch_manager.apply_patch(self.tmpdir, diff, approved=True)
        self.assertTrue(applied["applied"])
        self.assertEqual((Path(self.tmpdir) / "app.txt").read_text(encoding="utf-8"), "line1\nline2_edited\nline3\n")

    def test_git_apply_check_in_git_repo(self):
        if not shutil.which("git"):
            self.skipTest("git not installed")
        subprocess.run(["git", "init"], cwd=self.tmpdir, check=True, capture_output=True)
        subprocess.run(["git", "config", "user.email", "nova@example.com"], cwd=self.tmpdir, check=True)
        subprocess.run(["git", "config", "user.name", "NOVA"], cwd=self.tmpdir, check=True)
        subprocess.run(["git", "add", "app.txt"], cwd=self.tmpdir, check=True)
        subprocess.run(["git", "commit", "-m", "init"], cwd=self.tmpdir, check=True, capture_output=True)

        diff = patch_manager.generate_unified_diff("app.txt", "line1\nline2\nline3\n", "line1\nline2_git\nline3\n")
        preview = patch_manager.preview_patch(self.tmpdir, diff)
        self.assertEqual(preview["validation_method"], "git_apply_check")
        patch_manager.apply_patch(self.tmpdir, diff, approved=True)
        self.assertIn("line2_git", (Path(self.tmpdir) / "app.txt").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()

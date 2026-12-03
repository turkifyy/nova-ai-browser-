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


class TestDependencyCompatibility(unittest.TestCase):
    def test_requirements_nova_supports_python_313_and_preserves_ibm_provider(self):
        reqs = (BACKEND_ROOT / "requirements-nova.txt").read_text(encoding="utf-8")
        lines = [ln.strip() for ln in reqs.splitlines() if ln.strip() and not ln.strip().startswith("#")]

        self.assertIn("langchain-ibm==0.3.22", lines)
        self.assertNotIn("langchain-ibm==0.3.10", lines)
        self.assertIn("langgraph==0.3.34", lines)
        self.assertIn("browser-use==0.1.48", lines)

        llm_src = (BACKEND_ROOT / "src" / "utils" / "llm_provider.py").read_text(encoding="utf-8")
        self.assertIn("from langchain_ibm import ChatWatsonx", llm_src)
        self.assertIn('if provider == "ibm":', llm_src)
        self.assertIn("ChatWatsonx(", llm_src)

    def test_termux_setup_detects_changed_requirements_hash_and_reuses_venv(self):
        import hashlib

        tmpdir = Path(tempfile.mkdtemp(prefix="nova_setup_hash_test_"))
        try:
            backend_dir = tmpdir / "backend"
            scripts_dir = backend_dir / "scripts"
            fake_bin = tmpdir / "fake_bin"
            venv_bin = backend_dir / ".venv-nova" / "bin"
            for d in (scripts_dir, fake_bin, venv_bin):
                d.mkdir(parents=True, exist_ok=True)

            setup_copy = scripts_dir / "termux_setup.sh"
            setup_copy.write_text(
                (BACKEND_ROOT / "scripts" / "termux_setup.sh").read_text(encoding="utf-8"),
                encoding="utf-8",
            )
            setup_copy.chmod(0o755)

            (backend_dir / "nova_diag.py").write_text('print("{\\"status\\": \\"ok\\"}")\n', encoding="utf-8")

            real_py = shutil.which("python3")
            self.assertIsNotNone(real_py)

            # Fake system binaries so Stage 2 never invokes host apt-get
            for tool in ("git", "curl", "chromium"):
                p = fake_bin / tool
                p.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
                p.chmod(0o755)
            for tool in ("apt-get", "apt-cache"):
                p = fake_bin / tool
                p.write_text("#!/usr/bin/env bash\necho 'unexpected apt call' >&2\nexit 99\n", encoding="utf-8")
                p.chmod(0o755)

            sys_py = fake_bin / "python3"
            sys_py.write_text(
                f"#!/usr/bin/env bash\n"
                f"if [ \"${{1:-}}\" = \"-m\" ] && ( [ \"${{2:-}}\" = \"venv\" ] || [ \"${{2:-}}\" = \"pip\" ] ); then\n"
                f"  exit 0\n"
                f"fi\n"
                f"exec \"{real_py}\" \"$@\"\n",
                encoding="utf-8",
            )
            sys_py.chmod(0o755)

            pip_log = tmpdir / "pip.log"
            venv_py = venv_bin / "python3"
            # Fake venv python3 handles import probe cleanly and delegates other -c calls (hashlib) to real python3
            venv_py.write_text(
                f"#!/usr/bin/env bash\n"
                f"if [ \"${{1:-}}\" = \"-c\" ] && [[ \"${{2:-}}\" == import\\ browser_use* ]]; then\n"
                f"  exit 0\n"
                f"fi\n"
                f"exec \"{real_py}\" \"$@\"\n",
                encoding="utf-8",
            )
            venv_py.chmod(0o755)

            venv_pip = venv_bin / "pip"
            venv_pip.write_text(
                f"#!/usr/bin/env bash\necho \"$*\" >> \"{pip_log}\"\nexit 0\n",
                encoding="utf-8",
            )
            venv_pip.chmod(0o755)

            (venv_bin / "activate").write_text(
                f"export PATH=\"{venv_bin}:$PATH\"\n",
                encoding="utf-8",
            )
            marker_file = backend_dir / ".venv-nova" / ".existing_marker"
            marker_file.write_text("keep", encoding="utf-8")

            req_file = backend_dir / "requirements-nova.txt"
            req_file.write_text("langchain-ibm==0.3.10\n", encoding="utf-8")
            old_hash = hashlib.sha256(req_file.read_bytes()).hexdigest()
            (backend_dir / ".venv-nova" / ".nova-requirements.sha256").write_text(old_hash + "\n", encoding="utf-8")

            env = os.environ.copy()
            env["PATH"] = f"{fake_bin}:{env.get('PATH', '')}"
            env.pop("PREFIX", None)

            # 1) Matching hash -> skips pip install and reuses .venv-nova
            res1 = subprocess.run(["bash", str(setup_copy)], env=env, capture_output=True, text=True, check=True)
            self.assertIn("Reusing existing virtual environment", res1.stdout)
            self.assertIn("skipping pip install", res1.stdout)
            self.assertFalse(pip_log.exists())

            # 2) Changed requirements-nova.txt (0.3.10 -> 0.3.22) -> detects hash change, reuses .venv-nova, reinstalls
            req_file.write_text("langchain-ibm==0.3.22\n", encoding="utf-8")
            new_hash = hashlib.sha256(req_file.read_bytes()).hexdigest()
            res2 = subprocess.run(["bash", str(setup_copy)], env=env, capture_output=True, text=True, check=True)
            self.assertIn("Reusing existing virtual environment", res2.stdout)
            self.assertIn("Installing Python dependencies from requirements-nova.txt", res2.stdout)
            self.assertTrue(marker_file.exists())
            log_txt = pip_log.read_text(encoding="utf-8")
            self.assertIn("install --upgrade pip", log_txt)
            self.assertIn("install -r", log_txt)
            self.assertEqual(
                (backend_dir / ".venv-nova" / ".nova-requirements.sha256").read_text(encoding="utf-8").strip(),
                new_hash,
            )

            # 3) Next run with updated hash -> skips pip install again
            pip_log.unlink()
            res3 = subprocess.run(["bash", str(setup_copy)], env=env, capture_output=True, text=True, check=True)
            self.assertIn("skipping pip install", res3.stdout)
            self.assertFalse(pip_log.exists())
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)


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

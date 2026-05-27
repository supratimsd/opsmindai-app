"""
opsmindai/agents/testing/agent.py

Testing Agent — main entry point and job lifecycle manager.

Orchestrates the full testing pipeline:
    1. Clone repository and resolve target files
    2. test_generator   → generate LLM-based test stubs
    3. coverage_analyzer→ run tests, parse coverage, enforce gate
    4. regression_suite → build incident-driven regression tests (on trigger)
    5. Embed results in RAG KB
    6. Update job state in Redis throughout
    7. Post GitHub PR comment on gate failure

This module is called by tasks/testing_task.py Celery workers.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from typing import Any, Optional

from opsmindai.agents.testing.test_generator   import generate_tests, GeneratedTests
from opsmindai.agents.testing.coverage_analyzer import run_and_analyze, CoverageResult
from opsmindai.agents.testing.regression_suite  import generate_regression_tests, RegressionSuite

logger = logging.getLogger(__name__)

# Redis key patterns (mirror refactor agent convention)
_JOB_KEY        = "testing:job:{job_id}"
_USER_INDEX_KEY = "testing:user:{user_id}:jobs"

# Supported source extensions for test generation
_SUPPORTED_EXTS = {".py", ".js", ".ts", ".tsx", ".jsx"}


# ── Redis helpers ─────────────────────────────────────────────────────────────

def _job_key(job_id: str) -> str:
    return _JOB_KEY.format(job_id=job_id)


async def _update_job(redis, job_id: str, updates: dict) -> None:
    """Merge `updates` into the existing job state stored in Redis.

    Args:
        redis:   Async Redis client.
        job_id:  Unique job identifier.
        updates: Fields to merge into job state.
    """
    raw = await redis.get(_job_key(job_id))
    if not raw:
        logger.warning("Job %s not found in Redis — creating new state", job_id)
        state: dict = {}
    else:
        state = json.loads(raw)
    state.update(updates)
    await redis.setex(_job_key(job_id), 86400, json.dumps(state, default=str))


async def _index_job_for_user(redis, job_id: str, user_id: str) -> None:
    """Append job_id to the user's testing job history index in Redis."""
    idx_key = _USER_INDEX_KEY.format(user_id=user_id)
    await redis.lpush(idx_key, job_id)
    await redis.expire(idx_key, 86400 * 30)


# ── Source file cloning ───────────────────────────────────────────────────────

def _clone_repo(repo_url: str, branch: str, token: str) -> str:
    """
    Shallow-clone the repository to a temporary directory.

    Args:
        repo_url: HTTPS GitHub URL.
        branch:   Branch to clone.
        token:    GitHub PAT for authentication.

    Returns:
        Absolute path to the cloned directory.

    Raises:
        subprocess.CalledProcessError: If git clone fails.
    """
    work_dir  = tempfile.mkdtemp(prefix="opsmind_testing_")
    auth_url  = repo_url.replace("https://", f"https://{token}@")
    try:
        subprocess.run(
            ["git", "clone", "--depth=1", "--branch", branch, auth_url, work_dir],
            check=True,
            capture_output=True,
        )
    except subprocess.CalledProcessError:
        # Branch not found — clone HEAD (repo's default branch)
        import shutil
        shutil.rmtree(work_dir, ignore_errors=True)
        work_dir = tempfile.mkdtemp(prefix="opsmind_testing_")
        subprocess.run(
            ["git", "clone", "--depth=1", auth_url, work_dir],
            check=True,
            capture_output=True,
        )
        logger.info("Branch %r not found — cloned default branch of %s", branch, repo_url)
    logger.info("Cloned %s to %s", repo_url, work_dir)
    return work_dir


def _read_file(repo_root: str, file_path: str) -> str:
    """
    Read a single source file from the cloned repo.

    Args:
        repo_root: Root of the cloned repo.
        file_path: Relative path within the repo.

    Returns:
        File contents as a UTF-8 string.
    """
    abs_path = os.path.join(repo_root, file_path)
    with open(abs_path, encoding="utf-8", errors="replace") as f:
        return f.read()


# Directories to skip entirely during source collection
_SKIP_DIRS = {
    "__pycache__", ".git", "node_modules", "venv", ".venv",
    "tests", "test", "spec", "specs", ".github", "cypress",
    "e2e", "fixtures", "mocks", "__mocks__", "coverage",
    "dist", "build", ".next", ".nuxt", "out",
}

# File name patterns that indicate test/config files — skip these
_SKIP_FILE_PATTERNS = (
    ".test.", ".spec.", ".cy.", "_test.", "_spec.",
    "test_", "conftest", "jest.config", "babel.config",
    "webpack.config", "vite.config", "rollup.config",
    "tailwind.config", "postcss.config", "eslint",
    "prettier", "tsconfig", "setup.py", "setup.cfg",
)


def _is_source_file(fname: str) -> bool:
    """Return True only if the file looks like actual application source code."""
    fname_lower = fname.lower()
    # Skip test/config/spec files by name pattern
    if any(pat in fname_lower for pat in _SKIP_FILE_PATTERNS):
        return False
    return True


def _collect_source_files(repo_root: str) -> list[str]:
    """
    Walk repo and return application source file paths (relative).

    Skips test files, spec files, config files, and common non-source
    directories (node_modules, cypress, dist, etc.).

    Args:
        repo_root: Root of the cloned repo.

    Returns:
        List of relative file paths suitable for test generation.
    """
    result = []
    for root, dirs, files in os.walk(repo_root):
        # Prune skip dirs in-place so os.walk won't descend into them
        dirs[:] = [
            d for d in dirs
            if d.lower() not in _SKIP_DIRS and not d.startswith(".")
        ]
        for fname in files:
            if not any(fname.endswith(ext) for ext in _SUPPORTED_EXTS):
                continue
            if not _is_source_file(fname):
                continue
            rel = os.path.relpath(os.path.join(root, fname), repo_root)
            result.append(rel)
    return result


# ── Main agent entry points ───────────────────────────────────────────────────

async def run_generation(job_id: str, payload: dict, redis) -> None:
    """
    PHASE 1 — Generate test stubs for the target file(s).
    Called by Celery task: run_test_generation.

    Payload keys:
        repo_url    (str)   GitHub HTTPS URL
        file_path   (str)   Relative path; if omitted, generates for all files
        branch      (str)   Branch name (default: 'main')
        framework   (str)   'pytest' or 'jest' (default: 'pytest')
        coverage_threshold (float) 0.0–1.0 (default: 0.80)
        user_id     (str)   For Redis job index
        pr_number   (int)   Optional — GitHub PR number for PR comment
    """
    start = time.monotonic()
    await _update_job(redis, job_id, {"status": "running", "phase": "generation"})
    await _index_job_for_user(redis, job_id, payload.get("user_id", "anonymous"))

    repo_root: Optional[str] = None
    try:
        token      = os.environ.get("GITHUB_TOKEN", "")
        repo_url   = payload["repo_url"]
        branch     = payload.get("branch", "main")
        framework  = payload.get("framework", "pytest")
        threshold  = float(payload.get("coverage_threshold", 0.80))
        file_path  = payload.get("file_path")   # may be None → generate for all
        model      = payload.get("model") or None

        # Clone repo
        repo_root = _clone_repo(repo_url, branch, token)

        # Persistent dir — test files written here survive temp clone cleanup
        persistent_dir = os.path.join(
            os.environ.get("OPSMIND_OUTPUT_DIR", "/home/nabakumr/Videos/OpsMindAI-final/OpsMindAI-server/data/tests"),
            job_id,
        )
        os.makedirs(persistent_dir, exist_ok=True)
        logger.info("Persistent test output dir: %s", persistent_dir)

        # Resolve files to process
        if file_path:
            targets = [file_path]
        else:
            targets = _collect_source_files(repo_root)
            logger.info("Full repo scan: %d file(s) found", len(targets))

        generated: list[dict] = []
        all_warnings: list[str] = []

        async def _process_file(fp: str):
            """Process a single file — returns (status, payload)."""
            try:
                source = _read_file(repo_root, fp)
            except FileNotFoundError:
                logger.warning("Source file not found in repo: %s", fp)
                return None
            try:
                result: GeneratedTests = await generate_tests(
                    repo_url=repo_url,
                    file_path=fp,
                    source_code=source,
                    framework=framework,
                    threshold=threshold,
                    repo_root=repo_root,
                    model=model,
                    persistent_dir=persistent_dir,
                )
                if result.functions_processed == 0:
                    logger.info("Skipping %s — no public functions found", fp)
                    return ("warning", result.warnings)
                return ("ok", result)
            except Exception as exc:
                logger.warning("Test generation failed for %s: %s", fp, exc)
                return ("warning", [f"{fp}: {exc}"])

        total_files = len(targets)
        logger.info("[generation] job=%s  total source files to process: %d", job_id, total_files)

        completed_count = 0

        async def _throttled(fp: str):
            nonlocal completed_count
            async with semaphore:
                logger.info("[generation] job=%s  [%d/%d] processing: %s",
                            job_id, completed_count + 1, total_files, fp)
                result = await _process_file(fp)
                completed_count += 1
                status = "ok" if (result and result[0] == "ok") else "skipped/warn"
                logger.info("[generation] job=%s  [%d/%d] done (%s): %s",
                            job_id, completed_count, total_files, status, fp)
                return result

        # Process up to 4 files concurrently — ~4x faster for multi-file repos
        semaphore = asyncio.Semaphore(4)
        outcomes = await asyncio.gather(*[_throttled(fp) for fp in targets])

        for outcome in outcomes:
            if outcome is None:
                continue
            status, payload = outcome
            if status == "warning":
                all_warnings.extend(payload)
            else:
                result = payload
                generated.append({
                    "source_file":         result.source_file,
                    "output_file":         result.output_file,
                    "functions_processed": result.functions_processed,
                    "tokens_used":         result.tokens_used,
                    "model_used":          result.model_used,
                })
                all_warnings.extend(result.warnings)

        if not generated:
            # Build a helpful message based on what actually happened
            skip_count = len(all_warnings)
            if skip_count > 0:
                detail = (
                    f"Scanned {len(targets)} file(s) but found no public functions "
                    f"suitable for test generation. "
                    f"This usually means the repository contains only test/config/spec "
                    f"files, or all source files use only private (_) functions. "
                    f"Try specifying an explicit file_path with a source file, or check "
                    f"that the repo has application code (not just test files)."
                )
            else:
                detail = (
                    "No tests were generated. "
                    "Check that source files contain public functions and LLM is reachable."
                )
            raise RuntimeError(detail)

        duration = time.monotonic() - start
        logger.info(
            "Generation complete job=%s files=%d duration=%.2fs",
            job_id, len(generated), duration,
        )

        await _update_job(redis, job_id, {
            "status":         "generation_complete",
            "generated_files": generated,
            "warnings":        all_warnings,
            "repo_root":       repo_root,
            "persistent_dir":  persistent_dir,
            "repo_url":        repo_url,
            "branch":          branch,
            "framework":       framework,
            "threshold":       threshold,
            "duration_s":      round(duration, 2),
            "completed_at":    datetime.now(timezone.utc).isoformat(),
        })

    except Exception as exc:
        logger.exception("Generation failed for job %s", job_id)
        await _update_job(redis, job_id, {
            "status":       "failed",
            "error":        str(exc),
            "completed_at": datetime.now(timezone.utc).isoformat(),
            "duration_s":   round(time.monotonic() - start, 2),
        })
        if repo_root:
            shutil.rmtree(repo_root, ignore_errors=True)
        raise


async def run_suite(job_id: str, payload: dict, redis) -> None:
    """
    PHASE 2 — Execute generated tests and enforce coverage gate.
    Called by Celery task: run_test_suite.

    Payload keys:
        job_id     (str)  Source generation job ID (to load repo_root from Redis)
        pr_number  (int)  Optional — GitHub PR number for gate failure comment
    """
    start = time.monotonic()
    await _update_job(redis, job_id, {"status": "running", "phase": "suite_execution"})

    repo_root: Optional[str] = None
    try:
        # The API puts the generation job ID in payload["job_id"]
        # We must read state from THAT key, not the suite job's own key
        gen_job_id = payload.get("job_id") or job_id
        raw = await redis.get(_job_key(gen_job_id))
        if not raw:
            raise ValueError(
                f"Generation job {gen_job_id!r} not found in Redis. "
                "Please re-run Phase 1."
            )

        state      = json.loads(raw)
        repo_root  = state.get("repo_root")
        repo_url   = state.get("repo_url", payload.get("repo_url", ""))
        branch     = state.get("branch", payload.get("branch", "main"))
        framework  = state.get("framework", payload.get("framework", "pytest"))
        threshold  = float(state.get("threshold", payload.get("coverage_threshold", 0.80)))
        pr_number  = payload.get("pr_number")

        # ── Re-clone if temp dir is gone ────────────────────────────────
        if not repo_root or not os.path.isdir(repo_root):
            logger.warning(
                "repo_root %r is gone — re-cloning %s@%s for suite execution",
                repo_root, repo_url, branch,
            )
            if not repo_url:
                raise ValueError(
                    "repo_root is missing and repo_url is not stored in job state. "
                    "Cannot re-clone. Please re-run Phase 1."
                )
            token = os.environ.get("GITHUB_TOKEN", "")
            try:
                from opsmindai.core.config import settings
                token = getattr(settings, "GITHUB_TOKEN", None) or token
            except Exception:
                pass
            repo_root = _clone_repo(repo_url, branch, token or "")
            await _update_job(redis, gen_job_id, {"repo_root": repo_root})

        # ── Copy generated test files into the (possibly fresh) clone ────
        generated_files: list[dict] = state.get("generated_files", [])
        persistent_dir: str = state.get("persistent_dir", "")

        if generated_files:
            tests_dest = os.path.join(repo_root, "tests", "unit")
            os.makedirs(tests_dest, exist_ok=True)
            copied = 0

            for gf in generated_files:
                fname = os.path.basename(gf.get("output_file", ""))
                if not fname:
                    continue

                # Priority 1: persistent_dir (always survives temp cleanup)
                # Priority 2: original output_file path (may still exist)
                src_path = None
                if persistent_dir and os.path.exists(os.path.join(persistent_dir, fname)):
                    src_path = os.path.join(persistent_dir, fname)
                elif gf.get("output_file") and os.path.exists(gf["output_file"]):
                    src_path = gf["output_file"]

                if src_path:
                    dest = os.path.join(tests_dest, fname)
                    if os.path.abspath(src_path) != os.path.abspath(dest):
                        shutil.copy2(src_path, dest)
                    copied += 1
                    logger.info("Copied generated test %s → %s", src_path, dest)

            if copied == 0:
                logger.warning(
                    "Generated test files not found in persistent_dir=%r or original paths — "
                    "running tests on whatever exists in the cloned repo.",
                    persistent_dir,
                )
            else:
                logger.info("Copied %d generated test file(s) into %s", copied, tests_dest)

        coverage: CoverageResult = await run_and_analyze(
            job_id=job_id,
            repo_path=repo_root,
            repo_url=repo_url,
            branch=branch,
            framework=framework,
            threshold=threshold,
            pr_number=pr_number,
            redis=redis,
        )

        duration = time.monotonic() - start
        logger.info(
            "Suite complete job=%s coverage=%.1f%% delta=%.1f%% gate=%s duration=%.2fs",
            job_id,
            coverage.coverage_pct,
            coverage.delta_pct,
            coverage.gate_passed,
            duration,
        )

        await _update_job(redis, job_id, {
            "status":      "completed",
            "coverage": {
                "coverage_pct":   coverage.coverage_pct,
                "delta_pct":      coverage.delta_pct,
                "lines_covered":  coverage.lines_covered,
                "lines_total":    coverage.lines_total,
                "file_breakdown": coverage.file_breakdown,
                "gate_passed":    coverage.gate_passed,
                "threshold":      coverage.threshold,
                "previous_pct":   coverage.previous_pct,
            },
            "gate_passed":  coverage.gate_passed,
            "completed_at": datetime.now(timezone.utc).isoformat(),
            "duration_s":   round(duration, 2),
        })

    except Exception as exc:
        logger.exception("Suite execution failed for job %s", job_id)
        await _update_job(redis, job_id, {
            "status":       "failed",
            "error":        str(exc),
            "completed_at": datetime.now(timezone.utc).isoformat(),
            "duration_s":   round(time.monotonic() - start, 2),
        })
        raise

    finally:
        # Cleanup temp clone
        if repo_root and os.path.isdir(repo_root):
            shutil.rmtree(repo_root, ignore_errors=True)
            logger.debug("Cleaned up temp repo %s", repo_root)


async def run_regression(job_id: str, payload: dict, redis) -> None:
    """
    PHASE 3 — Build and run the regression + load + DB perf test suite.
    Called by Celery task: run_regression_suite.

    Payload keys:
        repo_url       (str)  GitHub HTTPS URL
        branch         (str)  Branch name (default: 'main')
        trigger_event  (dict) Event that triggered the regression run
        user_id        (str)  For Redis job index
    """
    start = time.monotonic()
    await _update_job(redis, job_id, {"status": "running", "phase": "regression"})
    await _index_job_for_user(redis, job_id, payload.get("user_id", "anonymous"))

    repo_root: Optional[str] = None
    try:
        token         = os.environ.get("GITHUB_TOKEN", "")
        repo_url      = payload["repo_url"]
        branch        = payload.get("branch", "main")
        trigger_event = payload.get("trigger_event", {"type": "manual"})

        repo_root = _clone_repo(repo_url, branch, token)

        suite: RegressionSuite = await generate_regression_tests(
            repo_url=repo_url,
            trigger_event=trigger_event,
            repo_root=repo_root,
        )

        duration = time.monotonic() - start
        logger.info(
            "Regression suite complete job=%s incidents=%d load=%d db=%d duration=%.2fs",
            job_id,
            suite.incident_tests_count,
            suite.load_tests_count,
            suite.db_perf_tests_count,
            duration,
        )

        # ── Persist output file to a stable directory before temp cleanup ──
        persistent_output = suite.output_file  # default: temp path
        if suite.output_file and os.path.exists(suite.output_file):
            persist_dir = os.path.join(
                os.environ.get("OPSMIND_OUTPUT_DIR", "/home/nabakumr/Videos/OpsMindAI-final/OpsMindAI-server/data/regression"),
                job_id,
            )
            os.makedirs(persist_dir, exist_ok=True)
            dest = os.path.join(persist_dir, os.path.basename(suite.output_file))
            shutil.copy2(suite.output_file, dest)
            persistent_output = dest
            logger.info("Regression output saved to %s", dest)

        await _update_job(redis, job_id, {
            "status":               "completed",
            "output_file":          persistent_output,
            "incident_tests_count": suite.incident_tests_count,
            "load_tests_count":     suite.load_tests_count,
            "db_perf_tests_count":  suite.db_perf_tests_count,
            "tokens_used":          suite.tokens_used,
            "model_used":           suite.model_used,
            "warnings":             suite.warnings,
            "completed_at":         datetime.now(timezone.utc).isoformat(),
            "duration_s":           round(duration, 2),
        })

    except Exception as exc:
        logger.exception("Regression suite failed for job %s", job_id)
        await _update_job(redis, job_id, {
            "status":       "failed",
            "error":        str(exc),
            "completed_at": datetime.now(timezone.utc).isoformat(),
            "duration_s":   round(time.monotonic() - start, 2),
        })
        raise

    finally:
        if repo_root and os.path.isdir(repo_root):
            shutil.rmtree(repo_root, ignore_errors=True)
#!/usr/bin/env python3
"""Constrained local-only MarkItDown bridge for WorkWise."""

from __future__ import annotations

import hashlib
import importlib.util
import io
import json
import math
import os
import re
import runpy
import sys
import time
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from typing import Any

from markitdown import MarkItDown


ENGINE_VERSION = "markitdown-v0.1.10-workwise-1"
ALLOWED_EXTENSIONS = {".pdf", ".docx", ".pptx", ".xlsx"}
MAX_INPUT_BYTES = 200 * 1024 * 1024
PPT_MASTER_MAX_REQUEST_PATH = 4096
PPT_MASTER_MAX_REPORTED_ISSUES = 12


def contained(root: Path, target: Path) -> bool:
    try:
        target.relative_to(root)
        return True
    except ValueError:
        return False


def safe_path(raw: Any, field: str) -> Path:
    if not isinstance(raw, str) or not raw.strip() or "\x00" in raw:
        raise ValueError(f"{field} is required")
    return Path(raw).expanduser().resolve(strict=False)


def ppt_master_root() -> Path:
    """Return the audited PPT Master snapshot bundled into the frozen sidecar."""
    frozen_root = getattr(sys, "_MEIPASS", "")
    candidates = [
        Path(frozen_root) / "ppt-master" if frozen_root else None,
        Path(os.environ["WORKWISE_PPT_MASTER_ROOT"]).expanduser()
        if os.environ.get("WORKWISE_PPT_MASTER_ROOT")
        else None,
        Path(__file__).resolve().parents[2] / "src" / "asset" / "skills" / "ppt-master",
    ]
    for candidate in candidates:
        if candidate and (candidate / "scripts" / "svg_to_pptx.py").is_file():
            return candidate.resolve(strict=True)
    raise ValueError("bundled PPT Master runtime is unavailable")


def bounded_ppt_path(root: Path, raw: Any, field: str, must_exist: bool) -> Path:
    if not isinstance(raw, str) or len(raw) > PPT_MASTER_MAX_REQUEST_PATH:
        raise ValueError(f"{field} is invalid")
    value = safe_path(raw, field)
    if not contained(root, value):
        raise ValueError(f"{field} must stay within workspaceRoot")
    if must_exist and not value.exists():
        raise ValueError(f"{field} does not exist")
    return value


def load_script_module(name: str, path: Path) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ValueError(f"unable to load PPT Master module: {path.name}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def summarize_ppt_quality_report(report: Any, stage: str) -> dict[str, Any] | None:
    if not isinstance(report, dict):
        return None
    categories = report.get("categories")
    if not isinstance(categories, dict):
        return None
    blocking = categories.get("blocking")
    introduced = categories.get("introduced")
    if not isinstance(blocking, dict) or not isinstance(introduced, dict):
        return None

    def compact_issues(value: Any) -> list[dict[str, str]]:
        if not isinstance(value, list):
            return []
        items: list[dict[str, str]] = []
        for issue in value[:PPT_MASTER_MAX_REPORTED_ISSUES]:
            if not isinstance(issue, dict):
                continue
            compact: dict[str, str] = {}
            file_name = issue.get("file")
            message = issue.get("message")
            if isinstance(file_name, str):
                compact["file"] = Path(file_name).name[:128]
            if isinstance(message, str):
                compact["message"] = message[:240]
            if compact:
                items.append(compact)
        return items

    summary = report.get("summary")
    blocking_issues = blocking.get("issues") if isinstance(blocking.get("issues"), list) else []
    introduced_issues = introduced.get("issues") if isinstance(introduced.get("issues"), list) else []
    compact_summary = {
        key: value for key, value in summary.items()
        if key in {"total", "passed", "warnings", "errors"} and isinstance(value, int)
    } if isinstance(summary, dict) else {}
    return {
        "schema": report.get("schema"),
        "stage": stage,
        "summary": compact_summary,
        "categories": {
            "blocking": {
                "count": blocking.get("count") if isinstance(blocking.get("count"), int) else len(blocking_issues),
                "issues": compact_issues(blocking_issues),
            },
            "introduced": {
                "count": introduced.get("count") if isinstance(introduced.get("count"), int) else len(introduced_issues),
            },
        },
    }


def call_ppt_master(operation: str, request: dict[str, Any]) -> dict[str, Any]:
    root = safe_path(request.get("workspaceRoot"), "workspaceRoot").resolve(strict=True)
    if not root.is_dir():
        raise ValueError("workspaceRoot must be a directory")
    skill_root = ppt_master_root()
    scripts_root = skill_root / "scripts"
    sys.path.insert(0, str(scripts_root))
    stdout = io.StringIO()
    stderr = io.StringIO()
    started = time.monotonic()
    exit_code = 0
    quality_check_payload: dict[str, Any] | None = None
    extra_payload: dict[str, Any] = {}

    def parse_json_stdout(raw_text: str) -> dict[str, Any] | None:
        text = raw_text.strip()
        if not text:
            return None
        try:
            parsed = json.loads(text)
            return parsed if isinstance(parsed, dict) else None
        except Exception:
            for line in reversed(text.splitlines()):
                line = line.strip()
                if not line.startswith("{"):
                    continue
                try:
                    parsed = json.loads(line)
                    if isinstance(parsed, dict):
                        return parsed
                except Exception:
                    continue
            return None

    def extract_published_paths(raw_text: str) -> dict[str, str]:
        published: dict[str, str] = {}
        mapping = {
            "[PPTX]": "outputPath",
            "[REPORT]": "reportPath",
            "[PDF]": "pdfPath",
        }
        for line in raw_text.splitlines():
            stripped = line.strip()
            for prefix, field_name in mapping.items():
                if not stripped.startswith(prefix):
                    continue
                raw_target = stripped[len(prefix):].strip()
                if not raw_target:
                    continue
                resolved_target = Path(raw_target).expanduser().resolve(strict=False)
                if contained(root, resolved_target) and resolved_target.is_file():
                    published[field_name] = str(resolved_target.relative_to(root))
        return published

    try:
        try:
            with redirect_stdout(stdout), redirect_stderr(stderr):
                if operation == "ppt-master-list-presets":
                    module = load_script_module(
                        "workwise_preset_shape_svg", scripts_root / "preset_shape_svg.py"
                    )
                    exit_code = int(module.main(["list"]) or 0)
                elif operation == "ppt-master-render-preset":
                    preset = request.get("presetName")
                    frame = request.get("frame")
                    fill = request.get("fill", "#1E3A5F")
                    if not isinstance(preset, str) or not re.fullmatch(
                        r"[A-Za-z0-9_]{1,80}", preset
                    ):
                        raise ValueError("presetName is invalid")
                    if (
                        not isinstance(frame, list)
                        or len(frame) != 4
                        or any(
                            not isinstance(value, (int, float))
                            or not math.isfinite(float(value))
                            or abs(float(value)) > 100_000
                            for value in frame
                        )
                    ):
                        raise ValueError("frame is invalid")
                    if not isinstance(fill, str) or not re.fullmatch(
                        r"#[0-9A-Fa-f]{6}", fill
                    ):
                        raise ValueError("fill is invalid")
                    module = load_script_module(
                        "workwise_preset_shape_svg", scripts_root / "preset_shape_svg.py"
                    )
                    exit_code = int(
                        module.main(
                            [
                                "render",
                                preset,
                                "--id",
                                f"preset-{int(time.time() * 1000)}",
                                "--frame",
                                *(str(float(value)) for value in frame),
                                "--fill",
                                fill,
                            ]
                        )
                        or 0
                    )
                elif operation == "ppt-master-import-pptx":
                    source = bounded_ppt_path(
                        root, request.get("inputPath"), "inputPath", True
                    )
                    output = bounded_ppt_path(
                        root,
                        request.get("outputDirectory"),
                        "outputDirectory",
                        False,
                    )
                    if (
                        source.suffix.lower() != ".pptx"
                        or source.stat().st_size > MAX_INPUT_BYTES
                    ):
                        raise ValueError(
                            "inputPath must be a PPTX no larger than 200 MiB"
                        )
                    output.mkdir(parents=True, exist_ok=True)
                    module = load_script_module(
                        "workwise_pptx_to_svg_cli", scripts_root / "pptx_to_svg.py"
                    )
                    previous_argv = sys.argv
                    try:
                        sys.argv = [
                            str(scripts_root / "pptx_to_svg.py"),
                            str(source),
                            "--output",
                            str(output),
                            "--embed-images",
                            "--inheritance-mode",
                            "flat",
                        ]
                        exit_code = int(module.main() or 0)
                    finally:
                        sys.argv = previous_argv
                elif operation == "ppt-master-import-pptx-native":
                    source = bounded_ppt_path(
                        root, request.get("inputPath"), "inputPath", True
                    )
                    output = bounded_ppt_path(
                        root,
                        request.get("outputDirectory"),
                        "outputDirectory",
                        False,
                    )
                    if (
                        source.suffix.lower() != ".pptx"
                        or source.stat().st_size > MAX_INPUT_BYTES
                    ):
                        raise ValueError(
                            "inputPath must be a PPTX no larger than 200 MiB"
                        )
                    output.mkdir(parents=True, exist_ok=True)
                    from pptx_to_svg import convert_pptx_to_svg
                    from pptx_to_svg.converter import ConvertOptions

                    result = convert_pptx_to_svg(
                        source,
                        output,
                        ConvertOptions(embed_images=True, inheritance_mode="flat"),
                    )
                    media_dir = output / "images"
                    media_count = (
                        sum(1 for item in media_dir.rglob("*") if item.is_file())
                        if media_dir.is_dir()
                        else 0
                    )
                    report = {
                        "slides": len(result.slides),
                        "mediaFiles": media_count,
                        "diagnostics": [
                            {
                                "slide": item.slide_index,
                                "code": item.code,
                                "message": item.message,
                            }
                            for item in (result.diagnostics or [])
                        ],
                        "renderer": "pptx-to-svg",
                        "originalRendering": False,
                    }
                    (output / "native-import-report.json").write_text(
                        json.dumps(report, ensure_ascii=False, indent=2),
                        encoding="utf-8",
                    )
                    print(f"Converted {len(result.slides)} slides, {media_count} media files.")
                elif operation == "ppt-master-export-pptx":
                    project = bounded_ppt_path(
                        root, request.get("projectPath"), "projectPath", True
                    )
                    draft = bool(request.get("draft", False))
                    publish_draft = bool(request.get("publishDraft", False))
                    also_pdf = bool(request.get("alsoPdf", False))
                    if not project.is_dir():
                        raise ValueError("projectPath must be a directory")
                    if draft and publish_draft:
                        raise ValueError("draft and publishDraft are mutually exclusive")
                    if also_pdf and not publish_draft:
                        raise ValueError("alsoPdf requires publishDraft")
                    source = request.get("source", "output")
                    if source == "output" and not publish_draft:
                        quality_report_file = (
                            project / "validation" / "svg_quality_report.json"
                        )
                        if not quality_report_file.is_file():
                            qc_module = load_script_module(
                                "workwise_svg_quality_checker_preflight",
                                scripts_root / "svg_quality_checker.py",
                            )
                            prev_argv = sys.argv
                            try:
                                sys.argv = [
                                    str(scripts_root / "svg_quality_checker.py"),
                                    str(project),
                                    "--canonical-authoring",
                                    "--stage",
                                    "final",
                                    "--json",
                                ]
                                qc_module.main()
                            except SystemExit:
                                pass
                            finally:
                                sys.argv = prev_argv
                    from svg_to_pptx import main as svg_to_pptx_main

                    if publish_draft:
                        cli_args = [str(project), "--publish-draft"]
                        if also_pdf:
                            cli_args.append("--also-pdf")
                        cli_args.append("--quiet")
                        exit_code = int(svg_to_pptx_main(cli_args) or 0)
                        if exit_code == 0:
                            extra_payload.update(extract_published_paths(stdout.getvalue()))
                    elif draft:
                        source = request.get("source", "output")
                        canvas_format = request.get("format", "ppt169")
                        if source not in {"output", "final"} or canvas_format not in {
                            "ppt169",
                            "ppt43",
                        }:
                            raise ValueError("PPT export options are invalid")
                        exit_code = int(
                            svg_to_pptx_main(
                                [
                                    str(project),
                                    "--source",
                                    source,
                                    "--format",
                                    canvas_format,
                                    "--draft",
                                    "--quiet",
                                ]
                            )
                            or 0
                        )
                        draft_path = project / "validation" / "preview" / "draft.pptx"
                        if exit_code == 0 and contained(root, draft_path) and draft_path.is_file():
                            extra_payload["outputPath"] = str(draft_path.relative_to(root))
                    else:
                        output = bounded_ppt_path(
                            root, request.get("outputPath"), "outputPath", False
                        )
                        source = request.get("source", "output")
                        canvas_format = request.get("format", "ppt169")
                        if output.suffix.lower() != ".pptx":
                            raise ValueError("outputPath must end in .pptx")
                        if source not in {"output", "final"} or canvas_format not in {
                            "ppt169",
                            "ppt43",
                        }:
                            raise ValueError("PPT export options are invalid")
                        output.parent.mkdir(parents=True, exist_ok=True)
                        exit_code = int(
                            svg_to_pptx_main(
                                [
                                    str(project),
                                    "--output",
                                    str(output),
                                    "--source",
                                    source,
                                    "--format",
                                    canvas_format,
                                    "--quiet",
                                ]
                            )
                            or 0
                        )
                elif operation == "ppt-master-publish-draft":
                    project = bounded_ppt_path(
                        root, request.get("projectPath"), "projectPath", True
                    )
                    if not project.is_dir():
                        raise ValueError("projectPath must be a directory")
                    also_pdf = bool(request.get("alsoPdf", False))
                    from svg_to_pptx import main as svg_to_pptx_main

                    cli_args = [str(project), "--publish-draft"]
                    if also_pdf:
                        cli_args.append("--also-pdf")
                    cli_args.append("--quiet")
                    exit_code = int(svg_to_pptx_main(cli_args) or 0)
                    if exit_code == 0:
                        extra_payload.update(extract_published_paths(stdout.getvalue()))
                elif operation == "ppt-master-quick-verify":
                    project = bounded_ppt_path(
                        root, request.get("projectPath"), "projectPath", True
                    )
                    if not project.is_dir():
                        raise ValueError("projectPath must be a directory")
                    mode = request.get("mode", "auto")
                    if mode not in {"auto", "quick", "guided"}:
                        raise ValueError("quick-verify mode must be auto, quick, or guided")
                    skip_preview = bool(request.get("skipPreview", False))
                    skip_expand = bool(request.get("skipExpand", False))
                    module = load_script_module(
                        "workwise_project_manager", scripts_root / "project_manager.py"
                    )
                    cli_args = ["quick-verify", str(project), "--mode", mode, "--json"]
                    if skip_preview:
                        cli_args.append("--skip-preview")
                    if skip_expand:
                        cli_args.append("--skip-expand")
                    exit_code = int(module.main(cli_args) or 0)
                    receipt = parse_json_stdout(stdout.getvalue())
                    extra_payload["exitCode"] = exit_code
                    if receipt is not None:
                        extra_payload["receipt"] = receipt
                elif operation == "ppt-master-inspect-reference":
                    project = bounded_ppt_path(
                        root, request.get("projectPath"), "projectPath", True
                    )
                    if not project.is_dir():
                        raise ValueError("projectPath must be a directory")
                    raw_refs = request.get("referencePaths")
                    if raw_refs is None:
                        single_ref = request.get("referencePath") or request.get("inputPath")
                        raw_refs = [single_ref] if single_ref is not None else None
                    if (
                        not isinstance(raw_refs, list)
                        or not raw_refs
                        or len(raw_refs) > 20
                    ):
                        raise ValueError("referencePaths must contain between 1 and 20 .pptx paths")
                    ref_paths: list[Path] = []
                    for raw_ref in raw_refs:
                        ref_path = bounded_ppt_path(root, raw_ref, "referencePaths", True)
                        if (
                            not ref_path.is_file()
                            or ref_path.is_symlink()
                            or ref_path.suffix.lower() != ".pptx"
                            or ref_path.stat().st_size > MAX_INPUT_BYTES
                        ):
                            raise ValueError(
                                "referencePaths entries must be regular .pptx files no larger than 200 MiB"
                            )
                        ref_paths.append(ref_path)
                    skip_preview = bool(request.get("skipPreview", False))
                    module = load_script_module(
                        "workwise_project_manager", scripts_root / "project_manager.py"
                    )
                    cli_args = [
                        "inspect-reference",
                        str(project),
                        *(str(p) for p in ref_paths),
                        "--json",
                    ]
                    if skip_preview:
                        cli_args.append("--skip-preview")
                    exit_code = int(module.main(cli_args) or 0)
                    receipt = parse_json_stdout(stdout.getvalue())
                    extra_payload["exitCode"] = exit_code
                    if receipt is not None:
                        extra_payload["receipt"] = receipt
                elif operation == "ppt-master-quality-check":
                    project = bounded_ppt_path(
                        root, request.get("projectPath"), "projectPath", True
                    )
                    stage = request.get("stage", "final")
                    if stage not in {"first-page", "final"}:
                        raise ValueError("quality-check stage must be first-page or final")
                    module = load_script_module(
                        "workwise_svg_quality_checker",
                        scripts_root / "svg_quality_checker.py",
                    )
                    previous_argv = sys.argv
                    try:
                        sys.argv = [
                            str(scripts_root / "svg_quality_checker.py"),
                            str(project),
                            "--canonical-authoring",
                            "--stage",
                            stage,
                            "--json",
                        ]
                        exit_code = int(module.main() or 0)
                    except SystemExit as error:
                        raw_code = error.code
                        exit_code = raw_code if isinstance(raw_code, int) else 1
                    finally:
                        sys.argv = previous_argv
                    report_name = (
                        "svg_quality_report.json"
                        if stage == "final"
                        else "svg_quality_first_page_report.json"
                    )
                    report_path = project / "validation" / report_name
                    report: dict[str, Any] | None = None
                    if report_path.is_file():
                        try:
                            report = summarize_ppt_quality_report(
                                json.loads(report_path.read_text("utf-8")), stage
                            )
                        except Exception:
                            report = None
                    quality_check_payload = {
                        "exitCode": exit_code,
                        "reportPath": str(report_path.relative_to(root)),
                        "report": report,
                    }
                else:
                    raise ValueError("unsupported PPT Master operation")
        except SystemExit as error:
            raw_code = error.code
            exit_code = raw_code if isinstance(raw_code, int) else 1
    finally:
        try:
            sys.path.remove(str(scripts_root))
        except ValueError:
            pass

    if (
        exit_code != 0
        and operation != "ppt-master-quality-check"
        and not (operation == "ppt-master-quick-verify" and "receipt" in extra_payload)
    ):
        raise ValueError(
            (stderr.getvalue().strip() or stdout.getvalue().strip() or "PPT Master failed")[
                :1000
            ]
        )
    payload: dict[str, Any] = {
        "ok": True,
        "operation": operation,
        "stdout": stdout.getvalue().strip(),
        "warnings": [
            line.strip()
            for line in stderr.getvalue().splitlines()
            if line.strip()
        ][:50],
        "durationMs": int((time.monotonic() - started) * 1000),
    }
    if operation in {"ppt-master-import-pptx", "ppt-master-import-pptx-native"}:
        payload["outputDirectory"] = str(
            bounded_ppt_path(
                root, request.get("outputDirectory"), "outputDirectory", True
            ).relative_to(root)
        )
    elif (
        operation == "ppt-master-export-pptx"
        and not request.get("draft")
        and not request.get("publishDraft")
    ):
        payload["outputPath"] = str(
            bounded_ppt_path(root, request.get("outputPath"), "outputPath", True).relative_to(
                root
            )
        )
    if extra_payload:
        payload.update(extra_payload)
    if quality_check_payload is not None:
        payload.update(quality_check_payload)
    return payload


def headings(markdown: str) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    for line in markdown.splitlines():
        match = re.match(r"^(#{1,6})\s+(.+?)\s*$", line)
        if match:
            result.append({"level": len(match.group(1)), "text": match.group(2)})
    return result[:2000]


def tables(markdown: str) -> list[dict[str, str]]:
    lines = markdown.splitlines()
    result: list[dict[str, str]] = []
    index = 0
    while index + 1 < len(lines):
        if "|" in lines[index] and re.match(r"^\s*\|?\s*:?-{3,}", lines[index + 1]):
            block = [lines[index], lines[index + 1]]
            index += 2
            while index < len(lines) and "|" in lines[index] and lines[index].strip():
                block.append(lines[index])
                index += 1
            result.append({"markdown": "\n".join(block)})
            if len(result) >= 500:
                break
            continue
        index += 1
    return result


def run(request: dict[str, Any]) -> dict[str, Any]:
    operation = request.get("operation", "parse-document")
    if operation != "parse-document":
        if not isinstance(operation, str):
            raise ValueError("operation must be a string")
        return call_ppt_master(operation, request)

    started = time.monotonic()
    workspace = safe_path(request.get("workspaceRoot"), "workspaceRoot").resolve(strict=True)
    source = safe_path(request.get("inputPath"), "inputPath").resolve(strict=True)
    output = safe_path(request.get("outputDirectory"), "outputDirectory")
    if not workspace.is_dir():
        raise ValueError("workspaceRoot must be a directory")
    if not contained(workspace, source) or not contained(workspace, output):
        raise ValueError("input and output must stay within workspaceRoot")
    if not source.is_file() or source.is_symlink():
        raise ValueError("input must be a regular non-link file")
    if source.suffix.lower() not in ALLOWED_EXTENSIONS:
        raise ValueError("unsupported document format")
    if source.stat().st_size > MAX_INPUT_BYTES:
        raise ValueError("document exceeds the 200 MiB limit")

    output.mkdir(parents=True, exist_ok=True)
    converter = MarkItDown(enable_plugins=False)
    # convert_local is deliberately used: the sidecar never accepts a URL and
    # never invokes MarkItDown's permissive remote conversion path.
    result = converter.convert_local(str(source))
    markdown = (result.text_content or "").replace("\r\n", "\n")
    source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
    markdown_path = output / "document.md"
    markdown_path.write_text(markdown, encoding="utf-8", newline="\n")
    payload = {
        "ok": True,
        "engine": "markitdown",
        "engineVersion": ENGINE_VERSION,
        "sourceSha256": source_hash,
        "markdownPath": str(markdown_path.relative_to(workspace)),
        "headings": headings(markdown),
        "tables": tables(markdown),
        "media": [],
        "references": [],
        "warnings": [],
        "durationMs": int((time.monotonic() - started) * 1000),
    }
    (output / "result.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return payload


def _run_frozen_bundled_script(script_arg: str, script_args: list[str]) -> int:
    """Allow frozen PPT Master orchestrators (quick-verify / inspect-reference)
    to run sibling bundled scripts via sys.executable without executing arbitrary paths."""
    scripts_root = (ppt_master_root() / "scripts").resolve(strict=True)
    target = Path(script_arg).expanduser().resolve(strict=True)
    if not contained(scripts_root, target) or not target.is_file() or target.suffix != ".py":
        raise ValueError("bundled script path is outside PPT Master scripts root")
    sys.path.insert(0, str(scripts_root))
    sys.argv = [str(target), *script_args]
    try:
        runpy.run_path(str(target), run_name="__main__")
        return 0
    except SystemExit as exc:
        code = exc.code
        return code if isinstance(code, int) else (0 if code is None else 1)


def main() -> int:
    # The bridge accepts exactly one bounded JSON request on stdin. Environment
    # proxy variables are removed as an additional network-denial safeguard.
    for name in list(os.environ):
        if name.lower().endswith("_proxy") or name.lower() == "no_proxy":
            os.environ.pop(name, None)
    if getattr(sys, "frozen", False) and len(sys.argv) >= 2:
        return _run_frozen_bundled_script(sys.argv[1], sys.argv[2:])
    raw = sys.stdin.buffer.read(1024 * 1024 + 1)
    if len(raw) > 1024 * 1024:
        raise ValueError("request exceeds 1 MiB")
    request = json.loads(raw.decode("utf-8"))
    if not isinstance(request, dict):
        raise ValueError("request must be an object")
    print(json.dumps(run(request), ensure_ascii=True))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:  # return a stable protocol error, not a traceback
        print(json.dumps({"ok": False, "code": "document_parse_failed", "message": str(error)}, ensure_ascii=True))
        raise SystemExit(2)

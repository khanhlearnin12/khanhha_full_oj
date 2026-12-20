"""Isolated batch judge script executed inside the local-oj-runner Docker container."""

import json
import subprocess
import sys
import time
from pathlib import Path


def normalize_output(text: str) -> str:
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").split("\n")]
    while lines and lines[-1] == "":
        lines.pop()
    return "\n".join(lines)


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({
            "overall": "RE",
            "compile_error": None,
            "results": [{"test": "runner", "verdict": "RE", "time_ms": 0.0, "detail": "Missing job config"}],
        }))
        return 0

    job_path = Path(sys.argv[1])
    job = json.loads(job_path.read_text(encoding="utf-8"))
    language = job["language"]
    src_path = job_path.parent / job["source_file"]
    time_limit = float(job.get("time_limit", 1.0))
    stems = list(job.get("stems", []))

    work_dir = Path("/work")
    tests_dir = Path("/tests")
    exe_path = work_dir / "main"

    if language == "cpp":
        compile_cmd = ["g++", "-O2", "-std=c++17", "-Wall", str(src_path), "-o", str(exe_path)]
        run_cmd = [str(exe_path)]
    elif language == "c":
        compile_cmd = ["gcc", "-O2", "-std=c17", "-Wall", str(src_path), "-o", str(exe_path)]
        run_cmd = [str(exe_path)]
    elif language == "python":
        compile_cmd = None
        run_cmd = ["python3", str(src_path)]
    else:
        print(json.dumps({
            "overall": "RE",
            "compile_error": None,
            "results": [{"test": "runner", "verdict": "RE", "time_ms": 0.0, "detail": f"Unsupported language: {language}"}],
        }))
        return 0

    if compile_cmd:
        try:
            comp = subprocess.run(
                compile_cmd,
                capture_output=True,
                text=True,
                timeout=10,
                cwd=str(work_dir),
            )
        except subprocess.TimeoutExpired:
            print(json.dumps({
                "overall": "CE",
                "compile_error": "Compilation timed out (>10s).",
                "results": [],
            }))
            return 0

        if comp.returncode != 0:
            print(json.dumps({
                "overall": "CE",
                "compile_error": comp.stderr,
                "results": [],
            }))
            return 0

    results = []
    overall = "AC"
    for stem in stems:
        in_data = (tests_dir / f"{stem}.in").read_text(encoding="utf-8", errors="replace")
        expected = (tests_dir / f"{stem}.out").read_text(encoding="utf-8", errors="replace")

        start = time.perf_counter()
        try:
            proc = subprocess.run(
                run_cmd,
                input=in_data,
                capture_output=True,
                text=True,
                timeout=time_limit,
                cwd=str(work_dir),
            )
            elapsed_ms = round((time.perf_counter() - start) * 1000, 1)

            if proc.returncode != 0:
                verdict = "RE"
                detail = proc.stderr[:500] or f"Exit code: {proc.returncode}"
            else:
                actual_norm = normalize_output(proc.stdout)
                expected_norm = normalize_output(expected)
                if actual_norm == expected_norm:
                    verdict = "AC"
                    detail = ""
                else:
                    verdict = "WA"
                    detail = f"Expected:\n{expected_norm[:300]}\n\nGot:\n{actual_norm[:300]}"
        except subprocess.TimeoutExpired:
            elapsed_ms = round(time_limit * 1000, 1)
            verdict = "TLE"
            detail = f"Vượt quá {time_limit}s"

        if verdict != "AC" and overall == "AC":
            overall = verdict

        results.append({
            "test": stem,
            "verdict": verdict,
            "time_ms": elapsed_ms,
            "detail": detail,
        })

    print(json.dumps({
        "overall": overall,
        "compile_error": None,
        "results": results,
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

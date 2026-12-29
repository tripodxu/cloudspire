"""Build the two Linux mount namespaces for one public CLI trial. No process I/O."""

from pathlib import Path
import re
import shlex
import shutil


def _base(executable: str) -> list[str]:
    # Both invocations get their own PID/network namespaces and new scratch space.
    return [
        executable, "--unshare-all", "--new-session", "--cap-drop", "ALL",
        "--die-with-parent", "--clearenv", "--dev", "/dev", "--proc", "/proc",
        "--size", "134217728", "--tmpfs", "/tmp", "--dir", "/tmp/home",
        "--ro-bind", "/usr/lib", "/usr/lib", "--ro-bind", "/usr/lib64", "/usr/lib64",
        "--ro-bind", "/usr/share/zoneinfo", "/usr/share/zoneinfo",
        "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--symlink", "usr/bin", "/bin",
    ]


def _environment(values: dict[str, str]) -> list[str]:
    args = []
    for key, value in values.items():
        if not re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]*", key) or "\0" in value:
            raise ValueError("Invalid sandbox environment")
        args.extend(("--setenv", key, value))
    return args


def _launcher() -> bytes:
    # Every word in the inner invocation is fixed. Caller arguments are
    # checked, never expanded into the command, environment or mount list.
    inner = _base("/engine/bwrap")
    for path in ("/usr/bin/python3.13", "/venv", "/work/input", "/data"):
        inner.extend(("--ro-bind", path, path))
    inner += _environment({
        "HOME": "/tmp/home", "LANG": "C.UTF-8", "TZ": "UTC",
        "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1",
        "BLIS_NUM_THREADS": "1", "NUMEXPR_NUM_THREADS": "1", "MPLBACKEND": "Agg",
    })
    inner += ["--chdir", "/work/input", "--", "/venv/bin/python", "-I", "-B", "/work/input/analysis.py"]
    guard = """#!/bin/sh
[ "$#" -eq 3 ] && [ "$1" = -I ] && [ "$2" = -B ] && [ "$3" = /work/input/analysis.py ] || exit 64
"""
    return (guard + "exec " + shlex.join(inner) + "\n").encode("ascii")


def make_command(root: Path, work: Path, env: dict[str, str], argv: list[str]) -> list[str]:
    """Use trusted host-selected inputs only. The caller owns the job directory."""
    if not argv or argv[0] != "/engine/bun" or any("\0" in arg for arg in argv):
        raise ValueError("Expected the isolated Bun entrypoint")
    bun = shutil.which("bun")
    if not bun:
        raise FileNotFoundError("Bun is required")
    if not root.is_absolute() or not work.is_absolute() or work.is_symlink():
        raise ValueError("Expected absolute job paths")
    for part in ("input", "out", "channel", "data"):
        path = work / part
        if path.is_symlink() or not path.is_dir():
            raise ValueError("Expected dedicated job directories")
    program = work / "input/analysis.py"
    if program.is_symlink() or not program.is_file() or any((work / "out").iterdir()):
        raise ValueError("Expected a regular input program and empty output directory")

    bwrap = root / "bench/bwrap/usr/bin/bwrap"
    launcher = work / "python"
    command = _base(str(bwrap))
    command += ["--dir", "/tmp/config", "--ro-bind", "/usr/bin", "/usr/bin",
                "--ro-bind", str(bwrap), "/engine/bwrap", "--ro-bind", bun, "/engine/bun",
                "--ro-bind", str(launcher), "/engine/python", "--ro-bind", str(root / "bench/science"), "/venv"]
    # Bun resolves these two aliases through tsconfig before tool selection.
    # Mount the checked files individually, only in the outer CLI namespace.
    for part in ("src", "node_modules", "package.json", "preload.ts", "tsconfig.json",
                 "stubs/ant-claude-for-chrome-mcp.ts", "stubs/color-diff-napi.ts"):
        command.extend(("--ro-bind", str(root / "check" / part), "/app/" + part))
    command += ["--ro-bind", str(work / "input"), "/work/input",
                "--ro-bind", str(work / "data"), "/data",
                "--ro-bind", str(work / "channel"), "/channel",
                "--bind", str(work / "out"), "/work/out"]
    command += _environment({
        **env, "PATH": "/engine:/usr/bin:/bin", "SHELL": "/bin/bash", "HOME": "/tmp/home",
        "CLAUDE_CONFIG_DIR": "/tmp/config", "LANG": "C.UTF-8", "TZ": "UTC",
    })
    with launcher.open("xb") as file:
        file.write(_launcher())
    launcher.chmod(0o500)
    return [*command, "--chdir", "/work/input", "--", *argv]

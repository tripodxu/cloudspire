"""Check bubblewrap argv and the literal launcher without starting any process."""

import os
from pathlib import Path
import shlex
import tempfile
import unittest
from unittest.mock import patch

from native_sandbox import make_command


def pairs(argv, flag):
    return [(argv[i + 1], argv[i + 2]) for i, value in enumerate(argv) if value == flag]


class TestNativeSandbox(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="native work ")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.work = self.root / "job"
        for folder in ("input", "out", "channel", "data"):
            (self.work / folder).mkdir(parents=True)
        (self.work / "input/analysis.py").touch()
        self.bun = self.root / "bin with spaces" / "bun"
        self.bun.parent.mkdir()
        self.bun.touch()
        self.bwrap = self.root / "bench/bwrap/usr/bin/bwrap"
        self.bwrap.parent.mkdir(parents=True)
        self.bwrap.touch()
        for folder in ("bench/science", "check/src", "check/node_modules"):
            (self.root / folder).mkdir(parents=True)
        (self.root / "check/stubs").mkdir()
        for file in ("package.json", "preload.ts", "tsconfig.json",
                     "stubs/ant-claude-for-chrome-mcp.ts", "stubs/color-diff-napi.ts", "stubs/unrelated.ts"):
            (self.root / "check" / file).touch()
        resolver = patch("native_sandbox.shutil.which", return_value=str(self.bun))
        self.which = resolver.start()
        self.addCleanup(resolver.stop)
        self.env = {"ANTHROPIC_UNIX_SOCKET": "/channel/mock.sock", "PATH": "unsafe", "HOME": "unsafe"}
        self.argv = ["/engine/bun", "--no-env-file", "/app/src/entrypoints/cli.tsx", "single arg with spaces"]

    def build(self):
        return make_command(self.root, self.work, self.env, self.argv)

    def assert_isolated(self, args):
        for flag in ("--unshare-all", "--new-session", "--clearenv", "--die-with-parent"):
            self.assertEqual(args.count(flag), 1)
        for forbidden in ("--share-net", "--setenv-fd", "--bind-try", "--ro-bind-try"):
            self.assertNotIn(forbidden, args)
        for flag, value in [("--cap-drop", "ALL"), ("--dev", "/dev"), ("--proc", "/proc"),
                            ("--chdir", "/work/input")]:
            self.assertEqual(args[args.index(flag) + 1], value)
        i = args.index("--size")
        self.assertEqual(args[i + 1:i + 4], ["134217728", "--tmpfs", "/tmp"])
        self.assertIn(("usr/lib", "/lib"), pairs(args, "--symlink"))
        self.assertIn(("usr/lib64", "/lib64"), pairs(args, "--symlink"))

    def test_exact_mounts_and_distinct_environments(self):
        with patch.dict(os.environ, {"PRIVATE_HOST": "secret"}):
            outer = self.build()
        self.assert_isolated(outer)
        self.assertEqual(outer[0], str(self.bwrap))
        self.assertEqual(outer[outer.index("--") + 1:], self.argv)
        self.assertNotIn("secret", outer)
        self.assertNotIn("unsafe", outer)
        self.assertEqual(pairs(outer, "--bind"), [(str(self.work / "out"), "/work/out")])
        system = {k: k for k in ("/usr/lib", "/usr/lib64", "/usr/share/zoneinfo")}
        expected = {**system, "/usr/bin": "/usr/bin", "/engine/bun": str(self.bun),
                    "/engine/bwrap": str(self.bwrap), "/engine/python": str(self.work / "python"),
                    "/work/input": str(self.work / "input"), "/data": str(self.work / "data"),
                    "/channel": str(self.work / "channel"), "/venv": str(self.root / "bench/science")}
        for part in ("src", "node_modules", "package.json", "preload.ts", "tsconfig.json"):
            expected["/app/" + part] = str(self.root / "check" / part)
        for stub in ("ant-claude-for-chrome-mcp.ts", "color-diff-napi.ts"):
            expected["/app/stubs/" + stub] = str(self.root / "check/stubs" / stub)
        self.assertCountEqual(pairs(outer, "--ro-bind"), [(v, k) for k, v in expected.items()])
        env = dict(pairs(outer, "--setenv"))
        self.assertEqual(env["PATH"], "/engine:/usr/bin:/bin")
        self.assertEqual(env["HOME"], "/tmp/home")
        self.assertEqual(env["SHELL"], "/bin/bash")
        self.assertEqual(env["CLAUDE_CONFIG_DIR"], "/tmp/config")
        self.assertCountEqual([outer[i + 1] for i, arg in enumerate(outer) if arg == "--dir"],
                              ["/tmp/home", "/tmp/config"])
        self.assertEqual(env["ANTHROPIC_UNIX_SOCKET"], "/channel/mock.sock")
        launcher = self.work / "python"
        source = launcher.read_text(encoding="utf-8")
        if os.name == "posix":
            self.assertEqual(launcher.stat().st_mode & 0o777, 0o500)
        self.assertNotIn("\r", launcher.read_bytes().decode())
        self.assertTrue(source.startswith("#!/bin/sh\n"))
        for guard in ('"$#" -eq 3', '"$1" = -I', '"$2" = -B', '"$3" = /work/input/analysis.py'):
            self.assertIn(guard, source)
        self.assertIn("exit ", source)
        for fragment in ("$@", "$*", "eval ", "secret", "/channel", "/work/out", str(self.root)):
            self.assertNotIn(fragment, source)
        inner = shlex.split(source.split("\nexec ", 1)[1])
        self.assert_isolated(inner)
        self.assertEqual(inner[0], "/engine/bwrap")
        self.assertEqual(inner[inner.index("--") + 1:], ["/venv/bin/python", "-I", "-B", "/work/input/analysis.py"])
        self.assertNotIn("--bind", inner)
        paths = [*system, "/usr/bin/python3.13", "/work/input", "/data", "/venv"]
        self.assertCountEqual(pairs(inner, "--ro-bind"), [(k, k) for k in paths])
        scoped = dict(pairs(inner, "--setenv"))
        self.assertNotIn("ANTHROPIC_UNIX_SOCKET", scoped)
        self.assertNotIn("CLAUDE_CONFIG_DIR", scoped)
        self.assertEqual(scoped["TZ"], "UTC")
        for var in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
            self.assertEqual(scoped[var], "1")
        with self.assertRaises(FileExistsError):
            self.build()

    def test_outer_values_stay_single_arguments_and_never_reach_the_inner_shell(self):
        token = "literal value with spaces and $unknown"
        self.env["FIXTURE"] = token
        outer = self.build()
        self.assertIn(("FIXTURE", token), pairs(outer, "--setenv"))
        self.assertNotIn(token, (self.work / "python").read_text(encoding="ascii"))

    def test_fail_closed_before_creating_the_launcher(self):
        for bad in ([], ["bun"], ["/engine/bun", "bad\0argument"]):
            with self.assertRaises(ValueError):
                make_command(self.root, self.work, {}, bad)
        self.which.return_value = None
        with self.assertRaises(FileNotFoundError):
            self.build()
        self.which.return_value = str(self.bun)
        (self.work / "out/preexisting.txt").touch()
        with self.assertRaises(ValueError):
            self.build()
        self.assertFalse((self.work / "python").exists())


if __name__ == "__main__":
    unittest.main()

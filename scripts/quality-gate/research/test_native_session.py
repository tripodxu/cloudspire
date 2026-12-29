import io
import json
from pathlib import Path
import tempfile
import unittest

from native_session import digest, encode, invocation, outputs, prepare, receive, send


class SessionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.src = self.root / "bench/public/data/grid/values.csv"
        self.src.parent.mkdir(parents=True)
        self.src.write_bytes(b"t\n1\n")
        self.program = b"print(1)"
        self.spec = {"files": {"analysis.py": {"body": encode(self.program), "sha256": digest(self.program)}},
                     "data": {"grid/values.csv": digest(self.src.read_bytes())}}

    def work(self):
        return Path(tempfile.mkdtemp(dir=self.root))

    def test_only_approved_bytes_reach_the_working_directory(self):
        work = self.work()
        self.src.with_name("other.csv").write_bytes(b"not approved")
        prepare(self.root, work, self.spec)
        self.src.write_bytes(b"modified")
        self.assertEqual((work / "input/analysis.py").read_bytes(), self.program)
        self.assertEqual((work / "data/grid/values.csv").read_bytes(), b"t\n1\n")
        self.assertFalse((work / "data/grid/other.csv").exists())
        with self.assertRaises(ValueError):
            prepare(self.root, self.work(), self.spec)
        self.spec["files"]["analysis.py"]["sha256"] = digest(b"wrong")
        with self.assertRaisesRegex(ValueError, "file mismatch"):
            prepare(self.root, self.work(), self.spec)

    def test_exclude_escaping_paths_sidecars_and_large_inputs(self):
        for name in ("../../analysis.py", "more.py", "a\\b.md", ".env", "a/b.md"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                prepare(self.root, self.work(), {**self.spec, "files": dict.fromkeys(
                    ["analysis.py", name], self.spec["files"]["analysis.py"])})
        with self.assertRaises(ValueError):
            prepare(self.root, self.work(), {**self.spec, "data": {"../values.csv": "0" * 64}})
        raw = b"0" * 131073
        with self.assertRaises(ValueError):
            prepare(self.root, self.work(), {"data": {}, "files": {
                "analysis.py": {"body": encode(raw), "sha256": digest(raw)}}})

    def test_outputs_need_matching_receipts(self):
        work = self.work()
        prepare(self.root, work, self.spec)
        out = work / "out/answer.md"
        out.write_bytes("结果".encode())
        self.assertEqual(outputs(work, 1)["answer.md"]["sha256"], digest(out.read_bytes()))
        for count in (0, 2):
            with self.assertRaises(ValueError):
                outputs(work, count)
        out.rename(out.with_suffix(".sh"))
        with self.assertRaises(ValueError):
            outputs(work, 1)

    def test_bounded_frames_do_not_accept_truncation_or_unexpected_env(self):
        buf = io.BytesIO()
        send({"input": "π\n"}, buf)
        self.assertEqual(receive(io.BytesIO(buf.getvalue())), {"input": "π\n"})
        for raw in (b"{}", b"[]\n", b" " * 256 + b"{}\n"):
            with self.assertRaises(ValueError):
                receive(io.BytesIO(raw), 128)
        settings = {"model": "test", "maxTurns": 8, "outputCap": 4096}
        env, argv = invocation(settings, "fixture")
        self.assertEqual(env["ANTHROPIC_API_KEY"], "fixture")
        self.assertEqual(env.get("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"), "1")
        self.assertEqual(json.loads(argv[argv.index("--settings") + 1])["permissions"]["ask"],
                         ["Read", "Write", "Bash"])
        for more in ({"controls": {"LD_PRELOAD": "file"}}, {"model": "--other"},
                     {"maxTurns": 25}, {"maxTurns": 24, "outputCap": 16384}):
            with self.assertRaises(ValueError):
                invocation({**settings, **more}, "fixture")

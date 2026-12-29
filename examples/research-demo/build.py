"""Build a portable Nimbus-12 demonstration. Python >= 3.9, standard library only."""

import argparse
import csv
import hashlib
import html
import json
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import zipfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
REPLAY = REPO / "scripts/quality-gate/research/replay_local_trial.py"
SAMPLES = [
    "temperature.csv", "rain.csv", "temperature.json", "rain.json", "question.txt", "corrections.txt",
]
CARDS = [
    "README.md", "agent/conversation.md", "agent/jobs.md", "github/README.md",
    "github/release.txt", "github/review.txt",
]
SCREENS = {
    "materials": "录入问题与资料", "conflict": "分歧与缺口", "evidence": "逐条查证原文",
    "initial": "温度初稿", "temperature": "温度修订", "verify": "核验样本原文",
    "missing": "降水缺测", "rain": "补齐降水", "paper": "PDF 原页定位",
    "release": "模拟仓库的版本事件", "proposal": "模拟提案与评审", "draft": "模拟提案的复算草稿",
    "memory": "会话记忆 · 启用前", "insights": "上下文洞察 · 模拟用量",
}


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("x", encoding="utf-8", newline="\n") as f:
        f.write(text)


def read(path):
    return path.read_text(encoding="utf-8")


def variant(text, before, after):
    if text.count(before) != 1:
        raise ValueError("Expected one sample change at " + before)
    return text.replace(before, after)


def cases(dest):
    for name in CARDS + ["data/" + name for name in SAMPLES]:
        write(dest / name, read(HERE / name))
    t = read(dest / "data/temperature.csv")
    r = read(dest / "data/rain.csv")
    write(dest / "data/temperature-draft.csv", variant(t, ",285.75\n", ",284\n"))
    write(dest / "data/rain-missing.csv", variant(r, "2024-07-01T12:00Z,3\n", ""))
    write(dest / "checks/mixed-lead.csv", variant(t, "T12:00Z,2024-07-02", "T06:00Z,2024-07-02"))
    write(dest / "checks/mixed-unit.csv", variant(t, ",K,283,", ",degC,283,"))
    write(dest / "checks/duplicate-time.csv", r + "2024-07-01T20:00+08:00,3\n")
    runpy.run_path(str(HERE / "library/build_papers.py"))["build"](dest / "library")
    for path in (REPLAY, REPO / "LICENSE", REPO / "NOTICE"):
        shutil.copyfile(path, dest / path.name)


def replay(dest, *args, issue=None):
    result = subprocess.run(
        [sys.executable, "-I", "-B", REPLAY.name, *args],
        cwd=dest, capture_output=True, encoding="utf-8", check=False,
    )
    if issue is None:
        if result.returncode != 0:
            raise ValueError((args, result.stderr))
    elif result.returncode != 1 or json.loads(result.stderr).get("code") != issue:
        raise ValueError((args, issue, result.stderr))


def references(dest):
    (dest / "reference").mkdir()
    for name in ("temperature", "rain", "temperature-draft"):
        plan = "data/" + name.split("-")[0] + ".json"
        sample = f"data/{name}.csv"
        record = f"reference/{name}.md"
        replay(dest, "--diagnose", plan, sample)
        replay(dest, "--calculate", plan, sample, record)
        replay(dest, sample, record)
        replay(dest, "--figure", sample, record, f"reference/{name}.svg")
    for kind, sample, issue in [
        ("rain", "data/rain-missing.csv", "coverage"),
        ("rain", "checks/duplicate-time.csv", "duplicate"),
        ("temperature", "checks/mixed-lead.csv", "lead"),
        ("temperature", "checks/mixed-unit.csv", "unit"),
    ]:
        replay(dest, "--diagnose", f"data/{kind}.json", sample, issue=issue)


def excerpts(dest):
    text = {key: read(dest / ("github/" + key + ".txt")).strip() for key in ("release", "review")}
    text["question"] = read(dest / "data/question.txt").strip()
    for filename, prefix, expected in [("conversation", "turn", 5), ("jobs", "job", 1)]:
        blocks = re.findall(r"^```text\n(.+?)\n```$",
                            read(dest / f"agent/{filename}.md"), re.MULTILINE | re.DOTALL)
        if len(blocks) != expected:
            raise ValueError("Unexpected number of example prompts in " + filename)
        text.update({prefix + str(i): block for i, block in enumerate(blocks, 1)})
    return text


def render(dest, captures):
    values = excerpts(dest)
    page = read(HERE / "guide.html")
    if set(re.findall(r"@@([a-z]+\d*)@@", page)) != set(values):
        raise ValueError("The guide and its prompts differ")
    page = re.sub(r"@@([a-z]+\d*)@@", lambda m: html.escape(values[m[1]]), page)
    # Render charts from the same samples the desktop imports.
    chart = {}
    for kind in ("temperature-draft", "temperature", "rain"):
        fields = ["amount_mm"] if kind == "rain" else ["obs", "baseline", "candidate"]
        rows = csv.DictReader(read(dest / f"data/{kind}.csv").splitlines())
        chart[kind] = [[float(row[k]) for k in fields] for row in rows]
    page = page.replace("<!-- chart-data -->", json.dumps(chart, allow_nan=False))
    gallery = []
    if captures:
        for name, label in SCREENS.items():
            image = captures / "shots" / (name + ".png")
            if image.is_file():
                target = f"reference/{name}.png"
                shutil.copyfile(image, dest / target)
                gallery.append(f'<a data-view="{name}" href="{target}" target="_blank" rel="noopener">{label} ↗</a>')
        for file in ["brief.md", "desktop-temperature.md", "desktop-rain.md", "mock-proposal.md"]:
            if (captures / file).is_file():
                shutil.copyfile(captures / file, dest / "reference" / file)
                if file.startswith("desktop-"):
                    replay(dest, "data/" + Path(file).stem[8:] + ".csv", "reference/" + file)
                gallery.append(f'<a href="reference/{file}" download>{file} ↓</a>')
    if gallery:
        gallery.insert(0, "<b>隔离桌面预览实录 · 合成数据</b>")
    page = page.replace("<!-- captures -->", "\n".join(gallery))
    write(dest / "START.html", page)


def pack(dest, pdf):
    if pdf:
        if not pdf.read_bytes().startswith(b"%PDF-"):
            raise ValueError("Expected the printed guide PDF")
        shutil.copyfile(pdf, dest / "guide.pdf")
    items = sorted(p for p in dest.rglob("*") if p.is_file())
    sums = "".join(hashlib.sha256(p.read_bytes()).hexdigest() + "  " +
                   p.relative_to(dest).as_posix() + "\n" for p in items)
    manifest = dest / "SHA256SUMS.txt"
    write(manifest, sums)
    archive = Path(str(dest) + ".zip")
    with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED) as z:
        for p in items + [manifest]:
            entry = zipfile.ZipInfo(p.relative_to(dest.parent).as_posix())
            entry.external_attr = 0o100644 << 16
            z.writestr(entry, p.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(archive) as z:
        if z.testzip() or len(z.namelist()) != len(items) + 1:
            raise ValueError("Archive check failed")
    print(f"Checked {len(items)} files and the manifest. Open {dest / 'START.html'}")
    print("ZIP SHA-256", hashlib.sha256(archive.read_bytes()).hexdigest(), archive)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dest", type=Path, help="New folder. A sibling ZIP will also be created.")
    parser.add_argument("--captures", type=Path, help="Optional reviewed demo screenshots and exports")
    parser.add_argument("--pdf", type=Path, help="Optional PDF printed from START.html")
    args = parser.parse_args()
    dest = args.dest.resolve()
    if dest.exists() or Path(str(dest) + ".zip").exists():
        parser.error("Choose a new output name. Existing files will not be replaced.")
    dest.mkdir(parents=True)
    cases(dest)
    references(dest)
    render(dest, args.captures)
    pack(dest, args.pdf)


if __name__ == "__main__":
    main()

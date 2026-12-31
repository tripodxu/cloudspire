#!/usr/bin/env python3
r"""
check_report.py — 报告交付前自动扫描：编译日志 + 图件 + 交叉引用。

用法：
  python check_report.py <report_case_dir>
检查项：
  1. main.pdf / main.log 存在
  2. main.log 中 0 个 "! " 错误（LaTeX Error）
  3. 0 个 undefined references / citations（含 ?? 的来源）
  4. 0 个 "Missing character"（缺字）
  5. \includegraphics 引用的文件在 figures/（或相对路径）存在
  6. \input 的 tex 文件存在
  7. 警告分类计数（可忽略项：xeCJK Redefining、hyperref Token not allowed、Underfull/Overfull）
退出码：0 全过；1 有阻塞项。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

BLOCKING = {
    'latex_error': re.compile(r'^! ', re.M),
    'undefined_ref': re.compile(r'Reference `[^\']+\' on page \d+ undefined|LaTeX Warning: Reference .* undefined'),
    'undefined_cite': re.compile(r'Citation `[^\']+\' on page \d+ undefined|LaTeX Warning: Citation .* undefined'),
    'unresolved': re.compile(r'There were undefined (?:references|citations)', re.I),
    'missing_char': re.compile(r'Missing character: There is no'),
}
WARN = {
    'headheight': re.compile(r'headheight is too small'),
    'overfull': re.compile(r'Overfull \\hbox'),
    'underfull': re.compile(r'Underfull \\hbox'),
    'hyperref_token': re.compile(r'Token not allowed in a PDF string'),
    'xecjk_redef': re.compile(r'Redefining CJKfamily'),
    'font_shape': re.compile(r'Font shape .* undefined'),
    'missing_fig': re.compile(r'File `[^\']+\' not found'),
}
INCLUDE_RE = re.compile(r'\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}')
INPUT_RE = re.compile(r'\\input\{([^}]+)\}')


def strip_comments(line):
    return re.sub(r'(?<!\\)%.*$', '', line)


def main():
    d = Path(sys.argv[1] if len(sys.argv) > 1 else '.').resolve()
    problems = []
    log = d / 'main.log'
    pdf = d / 'main.pdf'
    for file in (log, pdf, d / 'main.tex'):
        if not file.is_file() or not file.stat().st_size:
            problems.append(f'缺少 {file.name} 或内容为空')

    text = log.read_text(encoding='utf-8', errors='replace') if log.is_file() else ''
    stats = {}
    for k, pat in BLOCKING.items():
        n = len(pat.findall(text))
        stats[k] = n
        if n:
            problems.append(f'阻塞项 {k}: {n} 处')
    for k, pat in WARN.items():
        stats[k] = len(pat.findall(text))

    # ---- 图件与 \input 存在性（扫 main.tex 与所有被 input 的 tex）----
    texs = [d / 'main.tex'] if (d / 'main.tex').is_file() else []
    missing_figs = set()
    seen = set()
    stack = list(texs)
    while stack:
        t = stack.pop()
        if t in seen or not t.exists():
            continue
        seen.add(t)
        lines = t.read_text(encoding='utf-8', errors='replace').splitlines()
        src = '\n'.join(strip_comments(line) for line in lines)
        for m in INPUT_RE.finditer(src):
            name = m.group(1).strip()
            path = name if name.endswith('.tex') else name + '.tex'
            cand = (d / path).resolve()
            if not cand.is_relative_to(d) or not cand.is_file():
                problems.append(f'{t.name}: \\input{{{name}}} 文件不存在')
            else:
                stack.append(cand)
        for m in INCLUDE_RE.finditer(src):
            f = m.group(1).strip()
            cand = (d / f).resolve()
            if not cand.is_relative_to(d) or not cand.is_file() or not cand.stat().st_size:
                missing_figs.add(f)
    if missing_figs:
        problems.append(f'图件缺失 {len(missing_figs)} 个: ' + ', '.join(sorted(missing_figs)[:10]))

    # ---- 报告 ----
    print(f'== check_report: {d}')
    for k, v in stats.items():
        flag = 'BLOCK' if (k in BLOCKING and v) else ''
        print(f'  {k:<16} {v:>4}  {flag}')
    if problems:
        print('\n阻塞项：')
        for p in problems:
            print('  -', p)
    ok = not problems
    print('\nRESULT:', 'PASS' if ok else 'FAIL')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())

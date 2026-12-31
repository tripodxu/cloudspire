#!/usr/bin/env python3
"""
按 notes_results.md 的 AUDIT 标记逐项核对 results/ 下 CSV 的唯一记录。
python -I -B audit_notes.py --notes <笔记> --results <结果目录> --out <新核对表>

<!-- AUDIT: file=<表.csv> | where=<键>=<值> | field=<列名> | value=<数值> | tol=<容差> -->

where 用逗号连接多个等值条件，或用 row=<从零开始的行号>。
默认绝对容差 1e-6。rel=1 表示相对误差，以源表值的绝对值为分母。
源值为零时相对模式只接受声称值也为零。没有登记的数字不在核对范围内。
退出码 0 表示至少一项且全部通过，1 表示未通过，2 表示参数或依赖不满足。
"""
from __future__ import annotations

import argparse
import math
import re
import sys
from pathlib import Path

AUDIT_RE = re.compile(r'<!--\s*AUDIT:\s*((?:(?!<!--|-->).)*?)\s*-->', re.S)
AUDIT_START = re.compile(r'<!--\s*AUDIT:')


def parse_spec(s):
    d = {}
    for part in s.split('|'):
        part = part.strip()
        if '=' not in part:
            return {}
        k, v = part.split('=', 1)
        k = k.strip()
        if k in d or k not in ('file', 'where', 'field', 'value', 'tol', 'rel'):
            return {}
        d[k] = v.strip()
    return d


def _num(s):
    try:
        value = float(str(s).strip().replace('−', '-').replace('–', '-'))
        return value if math.isfinite(value) else None
    except Exception:  # noqa: BLE001
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--notes', required=True)
    ap.add_argument('--results', required=True)
    ap.add_argument('--out', default='notes_audit.md')
    a = ap.parse_args()

    notes = Path(a.notes)
    results = Path(a.results).resolve()
    output = Path(a.out)
    if output.exists():
        ap.error('请指定新核对表，保留原件和历次订正记录')
    text = notes.read_text(encoding='utf-8', errors='replace')

    try:
        import pandas as pd
    except Exception as e:  # noqa: BLE001
        print(f'需要 pandas: {e}')
        return 2

    rows = []
    line_starts = [0]
    for ln in text.splitlines(keepends=True):
        line_starts.append(line_starts[-1] + len(ln))

    def line_of(pos):
        lo, hi = 0, len(line_starts) - 1
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if line_starts[mid] <= pos:
                lo = mid
            else:
                hi = mid - 1
        return lo + 1

    for m in AUDIT_START.finditer(text):
        marker = AUDIT_RE.match(text, m.start())
        spec = parse_spec(marker.group(1)) if marker else {}
        line = line_of(m.start())
        file_, where, field = spec.get('file', ''), spec.get('where', ''), spec.get('field', '')
        claimed = _num(spec.get('value', ''))
        tol = _num(spec.get('tol', '1e-6'))
        rel = spec.get('rel', '0').lower() in ('1', 'true')

        status, computed, note = 'FAIL', None, ''
        p = (results / file_).resolve() if file_ and not Path(file_).anchor else None
        if not marker:
            note = '登记标记未闭合'
        elif not file_ or not field:
            note = '规范不完整'
        elif p is None or not p.is_relative_to(results) or p.suffix.lower() != '.csv':
            note = '需要结果目录内的相对 CSV 路径'
        elif not p.is_file():
            note = f'缺文件 {file_}'
        elif spec.get('rel', '0').lower() not in ('0', '1', 'false', 'true'):
            note = 'rel 定义无效'
        elif tol is None or tol < 0:
            note = 'tol 须为非负有限数值'
        elif claimed is None:
            note = 'value 非数值'
        else:
            try:
                # 标识符按源文件的原文匹配，保留站号前导零和 NA 等字符。
                df = pd.read_csv(p, dtype=str, keep_default_na=False)
                if where.startswith('row='):
                    if not re.fullmatch(r'row=\d+', where):
                        raise ValueError('行号无效')
                    sel = df.iloc[[int(where[4:])]]
                elif where:
                    sel = df
                    for kv in where.split(','):
                        k, v = kv.split('=', 1)
                        k, v = k.strip(), v.strip()
                        if k not in df.columns:
                            note = f'无列 {k}'
                            sel = df.iloc[0:0]
                            break
                        sel = sel[sel[k].str.strip() == v]
                else:
                    sel = df
                if sel.empty:
                    note = note or 'where 过滤后为空'
                elif len(sel) != 1:
                    note = 'where 匹配多行，请指定唯一记录'
                elif field not in df.columns:
                    note = f'无列 {field}'
                else:
                    computed = _num(sel[field].iloc[0])
                    if computed is None:
                        note = 'field 缺失或非有限数值'
                    else:
                        err = abs(computed - claimed)
                        if rel:
                            err = err / abs(computed) if computed else (math.inf if err else 0)
                        status = 'PASS' if err <= tol else 'FAIL'
            except Exception as e:  # noqa: BLE001
                note = f'读取出错: {e}'

        rows.append(dict(line=line, file=file_, where=where, field=field,
                         claimed=claimed, computed=computed, status=status,
                         note=note, tol=tol, rel=rel))

    n = len(rows)
    npass = sum(1 for r in rows if r['status'] == 'PASS')

    def fmt(v):
        if v is None:
            return '—'
        return f'{v:.6g}'

    out = ['# notes_audit — notes_results.md 数字 vs results/ 逐项核对', '',
           f'- notes: `{notes.name}`  - results: `{results}`',
           f'- 登记项: {n}  PASS: {npass}  FAIL: {n - npass}',
           f'- 复算: `python audit_notes.py --notes {notes.name} --results {results.name}`',
           '', '| 行 | 文件 | 条件 | 字段 | 笔记值 | 复算值 | 误差 | 判定 | 备注 |',
           '|---|---|---|---|---|---|---|---|---|']
    for r in rows:
        err = ''
        if r['computed'] is not None and r['claimed'] is not None:
            if r['rel']:
                delta = abs(r['computed'] - r['claimed'])
                d = delta / abs(r['computed']) if r['computed'] else (math.inf if delta else 0)
                err = f'{d:.2e} rel'
            else:
                err = f'{abs(r["computed"]-r["claimed"]):.2e}'
        out.append(f'| {r["line"]} | {r["file"]} | {r["where"]} | {r["field"]} | '
                   f'{fmt(r["claimed"])} | {fmt(r["computed"])} | {err} | '
                   f'{"✅" if r["status"]=="PASS" else "❌"} {r["status"]} | {r["note"]} |')
    out.append('')
    out.append('## 未通过项')
    fails = [r for r in rows if r['status'] != 'PASS']
    if not n:
        out.append('没有登记可核对的数字，尚未核验。')
    elif not fails:
        out.append('无。')
    else:
        for r in fails:
            out.append(f'- 行 {r["line"]}: `{r["file"]}` {r["where"]} {r["field"]} '
                       f'笔记 {fmt(r["claimed"])} vs 复算 {fmt(r["computed"])} — {r["note"] or "超差"}')
    out.append('')
    out.append('## 订正记录')
    out.append('（每次订正后在此追加：日期 / 原表述 / 订正后 / 依据。）')

    with output.open('x', encoding='utf-8') as stream:
        stream.write('\n'.join(out) + '\n')
    print('\n'.join(out[:8]))
    print(f'written {a.out}')
    return 0 if n and npass == n else 1


if __name__ == '__main__':
    sys.exit(main())

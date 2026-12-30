#!/usr/bin/env python3
"""
audit_notes.py — 只读核对脚本：把 notes_results.md 里每个可核对的数字与 results/ 的源文件逐项比对。

为什么需要：报告里 90% 的定量错误不是算错，而是「笔记改了、正文没改」或
「引了旧版结果文件」。参考个例靠一份 182 项自动核对表把这类漂移清零
（notes_audit.md），并把每次订正留痕（订正记录）。

用法：
  python audit_notes.py --notes notes_results.md --results results/ --out notes_audit.md

在 notes_results.md 中用特殊注释登记待核对数字（否则只靠正则猜不可靠）：
  <!-- AUDIT: file=doksuri_key_nodes.csv | where=label=登陆 | field=pres_hpa | value=945 | tol=0.5 -->
  <!-- AUDIT: file=x.csv | where=col=stage,val=残涡期 | field=mean | value=2.39 | tol=0.01 -->
  <!-- AUDIT: file=x.csv | where=row=3 | field=zeta | value=1.2e-03 | tol=1e-4 | rel=1 -->

字段说明：
  file   相对 results/ 的 CSV 文件名
  where  过滤条件：col=val 对（逗号分隔，全部满足）或 row=N（0 基数据行）
  field  要比较的列
  value  笔记声称的数值
  tol    绝对容差（默认 1e-6）
  rel    为 1 时按相对误差 |v-c|/|c| <= tol 判（tol 改成相对值，如 0.05）

没有登记的数字不会被检查（坦白说明：自动猜数字不可靠）。
输出：Markdown 核对表 + 逐项 PASS/FAIL + 汇总；退出码 0 全过，1 有未通过。
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

AUDIT_RE = re.compile(r'<!--\s*AUDIT:\s*(.*?)\s*-->')


def parse_spec(s):
    d = {}
    for part in s.split('|'):
        part = part.strip()
        if not part or '=' not in part:
            continue
        k, v = part.split('=', 1)
        d[k.strip()] = v.strip()
    return d


def _num(s):
    try:
        return float(str(s).strip().replace('−', '-').replace('–', '-'))
    except Exception:  # noqa: BLE001
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--notes', required=True)
    ap.add_argument('--results', required=True)
    ap.add_argument('--out', default='notes_audit.md')
    a = ap.parse_args()

    notes = Path(a.notes)
    results = Path(a.results)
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

    for m in AUDIT_RE.finditer(text):
        spec, raw = parse_spec(m.group(1)), m.group(0)
        line = line_of(m.start())
        file_, where, field = spec.get('file', ''), spec.get('where', ''), spec.get('field', '')
        claimed = _num(spec.get('value', ''))
        tol = _num(spec.get('tol', '1e-6')) or 1e-6
        rel = spec.get('rel', '0') in ('1', 'true', 'True')

        status, computed, note = 'FAIL', None, ''
        p = results / file_
        if not file_ or not field:
            note = '规范不完整'
        elif not p.exists():
            note = f'缺文件 {file_}'
        elif claimed is None:
            note = 'value 非数值'
        else:
            try:
                df = pd.read_csv(p)
                if where.startswith('row='):
                    sel = df.iloc[[int(where.split('=')[1])]]
                elif where:
                    sel = df
                    for kv in where.split(','):
                        k, v = kv.split('=', 1)
                        k, v = k.strip(), v.strip()
                        if k not in df.columns:
                            note = f'无列 {k}'
                            sel = df.iloc[0:0]
                            break
                        col = df[k]
                        vn, cn = _num(v), None
                        if col.dtype.kind in 'ifc' and vn is not None:
                            sel = sel[sel[k].astype(float) == vn]
                        else:
                            sel = sel[sel[k].astype(str) == v]
                else:
                    sel = df
                if sel.empty:
                    note = note or 'where 过滤后为空'
                elif field not in df.columns:
                    note = f'无列 {field}'
                else:
                    vals = pd.to_numeric(sel[field], errors='coerce').dropna()
                    if vals.empty:
                        note = 'field 非数值/全 NaN'
                    else:
                        computed = float(vals.iloc[0])
                        if rel:
                            err = abs(computed - claimed) / abs(computed) if computed != 0 else abs(claimed)
                            ok = err <= tol
                        else:
                            ok = abs(computed - claimed) <= tol
                        status = 'PASS' if ok else 'FAIL'
            except Exception as e:  # noqa: BLE001
                note = f'读取出错: {e}'

        rows.append(dict(line=line, file=file_, where=where, field=field,
                         claimed=claimed, computed=computed, status=status,
                         note=note, tol=tol, rel=rel, raw=raw))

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
                d = abs(r['computed'] - r['claimed']) / abs(r['computed']) if r['computed'] else 0
                err = f'{d:.2e} rel'
            else:
                err = f'{abs(r["computed"]-r["claimed"]):.2e}'
        out.append(f'| {r["line"]} | {r["file"]} | {r["where"]} | {r["field"]} | '
                   f'{fmt(r["claimed"])} | {fmt(r["computed"])} | {err} | '
                   f'{"✅" if r["status"]=="PASS" else "❌"} {r["status"]} | {r["note"]} |')
    out.append('')
    out.append('## 未通过项')
    fails = [r for r in rows if r['status'] != 'PASS']
    if not fails:
        out.append('无。')
    else:
        for r in fails:
            out.append(f'- 行 {r["line"]}: `{r["file"]}` {r["where"]} {r["field"]} '
                       f'笔记 {fmt(r["claimed"])} vs 复算 {fmt(r["computed"])} — {r["note"] or "超差"}')
    out.append('')
    out.append('## 订正记录')
    out.append('（每次订正后在此追加：日期 / 原表述 / 订正后 / 依据。）')

    Path(a.out).write_text('\n'.join(out) + '\n', encoding='utf-8')
    print('\n'.join(out[:8]))
    print(f'written {a.out}')
    return 0 if npass == n else 1


if __name__ == '__main__':
    sys.exit(main())

"""Build an offline, searchable two-page case note and alternative catalog imports."""

import argparse
import csv
from datetime import datetime, timedelta
from pathlib import Path


TITLE = "Nimbus-12 paired temperature audit (synthetic demo)"
AUTHOR = "Cloudspire Demo"
FINDING = "Nimbus-12 reduced MAE by 0.5625 K, below the 1 K target."
LAST = "At 00 UTC on 2 July, absolute error rose from 2 K to 2.75 K."
RECORDS = [
    ("nimbus12", TITLE, FINDING + " " + LAST),
    ("nimbus12subset", "Nimbus-12 subset sensitivity (synthetic demo)",
     "Using only the first three pairs gives a 1 K reduction. This subset omits the "
     "final valid time and cannot establish the four-pair result. Same synthetic data."),
]
INK, MUTED, TEAL = "122E43", "466074", "006E67"
PALE, RULE = "E9F5F2", "D9E4E9"
WIDTH, HEIGHT = 595, 842


def paired_rows():
    """Keep the printed table and figure tied to the sample the audience imports."""
    def stamp(time):
        # Keep the English PDF byte-for-byte stable regardless of the host locale.
        return f"{time.day:02d} {('Jun', 'Jul')[time.month - 6]} {time.hour:02d}"

    sample = Path(__file__).resolve().parents[1] / "data" / "temperature.csv"
    with sample.open(encoding="utf-8-sig", newline="") as stream:
        records = list(csv.DictReader(stream))
    if len(records) != 4:
        raise ValueError("Nimbus-12 needs all four valid times")
    rows = []
    for i, row in enumerate(records):
        issue, valid = (datetime.strptime(row[key], "%Y-%m-%dT%H:%MZ") for key in ("issue_time", "valid_time"))
        obs, base, candidate = (float(row[key]) for key in ("obs", "baseline", "candidate"))
        if (valid != datetime(2024, 7, 1, 6) + timedelta(hours=6 * i) or valid - issue != timedelta(hours=12)
                or row["unit"] != "K" or abs(base - obs) != 2 or abs(candidate - obs) != (2.75 if i == 3 else 1)
                or (i == 3 and (obs, base, candidate) != (283, 285, 285.75))):
            raise ValueError(f"Sample row {i + 2} disagrees with the case note")
        rows.append((stamp(issue), stamp(valid), obs, base, candidate))
    return rows


def literal(value):
    return "(" + str(value).replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") + ")"


def rgb(color):
    return " ".join(f"{v / 255:.4f}" for v in bytes.fromhex(color)) + " rg"


class Page:
    """Absolute coordinates in points from the upper left. Text remains selectable."""

    def __init__(self):
        self.commands = []

    def text(self, x, y, value, size=12, color=INK, font="R"):
        self.commands.append(f"{rgb(color)} BT /{font} {size} Tf {x} {HEIGHT-y} Td {literal(value)} Tj ET")

    def box(self, x, y, width, height, color):
        self.commands.append(f"{rgb(color)} {x} {HEIGHT-y-height} {width} {height} re f")

    def finish(self, number):
        self.box(48, 773, 499, 1, RULE)
        self.text(48, 795, "CLOUDSPIRE    /    SYNTHETIC DEMO    /    NIMBUS-12", 9, MUTED, "B")
        self.text(518, 795, f"{number} / 2", 10, MUTED, "B")
        return "\n".join(self.commands).encode("ascii")


def setup_page(rows):
    p = Page()
    p.box(0, 0, WIDTH, 196, INK)
    p.box(48, 42, 23, 3, "5DDBC1")
    p.text(48, 72, "SYNTHETIC DEMO     /     FORECAST VERIFICATION", 10, "96E2D4", "B")
    p.text(46, 126, "Nimbus-12", 44, "FFFFFF", "B")
    p.text(48, 161, "Paired temperature audit    /    v1.1.0    /    12-hour lead    /    July 2024", 15, "D9E9F1")
    p.text(48, 246, "Can we claim a 1 K gain?", 22, INK, "B")
    p.text(48, 275, "We compare two forecasts against the same observations at one fictional site.")
    p.text(48, 295, "The target is a reduction of at least 1 K in mean absolute error (MAE).")
    p.text(48, 350, "Methods", 18, TEAL, "B")
    p.text(48, 378, "Match all four valid times, six hours apart, ending at 2024-07-02T00:00Z.")
    p.text(48, 398, "For each model, average the four absolute differences from the observations.")
    p.text(48, 418, "Subtract candidate MAE from baseline MAE. Keep the same rows for both.")
    p.text(48, 472, "Table 1. Paired forecasts in K, all times UTC in 2024", 13, INK, "B")
    labels = ("Issue", "Valid", "Observed", "Baseline", "Candidate")
    for i, row in enumerate([labels, *rows]):
        y = 488 + 33 * i
        if i == 0 or i == 4:
            p.box(48, y, 499, 33, INK if i == 0 else PALE)
        else:
            p.box(48, y + 32, 499, 1, RULE)
        for x, value in zip((61, 164, 269, 365, 460), row):
            label = f"{value:g}" if isinstance(value, float) else value
            p.text(x, y + 21, label, 11, "FFFFFF" if i == 0 else INK, "B" if i in (0, 4) else "R")
    p.text(48, 697, "Check the final row", 14, TEAL, "B")
    p.text(48, 720, "The candidate is 285.75 K at the last valid time. Keep this row in the sample.")
    p.text(48, 740, "A missing pair would make the specified comparison incomplete.")
    return p.finish(1)


def results_page(rows):
    p = Page()
    p.box(48, 43, 31, 4, TEAL)
    p.text(46, 92, "Results", 34, INK, "B")
    # Deliberately keep these passages on single lines for stable citation anchors.
    p.text(48, 132, FINDING, 16, TEAL, "B")
    p.text(48, 165, "Across four paired forecasts, baseline MAE was 2 K and candidate MAE was 1.4375 K.")
    p.text(48, 187, LAST)
    p.text(48, 239, "Figure 1. Absolute error by valid time", 14, INK, "B")
    p.box(48, 256, 499, 257, "F3F7F9")
    p.text(64, 284, "Valid (UTC)", 10, MUTED, "B")
    p.box(161, 275, 10, 10, MUTED)
    p.text(178, 284, "Baseline", 10, MUTED, "B")
    p.box(250, 275, 10, 10, TEAL)
    p.text(267, 284, "Candidate", 10, TEAL, "B")
    p.text(416, 284, "Error in K", 10, MUTED, "B")
    for i, (_, valid, obs, base, candidate) in enumerate(rows):
        y = 308 + 51 * i
        p.text(64, y + 18, valid, 11, INK, "B")
        for offset, forecast, color in ((0, base, MUTED), (15, candidate, TEAL)):
            error = abs(forecast - obs)
            width = 110 * error
            p.box(161, y + offset, width, 11, color)
            p.text(169 + width, y + offset + 10, f"{error:g}", 11, color, "B")
    p.text(48, 559, "Discussion", 18, TEAL, "B")
    p.text(48, 586, "Using only the first three pairs gives a 1 K gain. That changes the sampling window.")
    p.text(48, 606, "The full sample falls short by 0.4375 K. Four pairs cannot establish seasonal skill.")
    p.box(48, 644, 499, 95, PALE)
    p.box(48, 644, 4, 95, TEAL)
    p.text(67, 672, "Reproduction check", 13, INK, "B")
    p.text(67, 697, "Use the four rows in Table 1. Sum the absolute errors to get 8 K and 5.75 K.")
    p.text(67, 718, "Divide each sum by four before comparing the reduction with the 1 K target.")
    return p.finish(2)


def document():
    """Small deterministic PDF 1.4 with two built-in fonts and a document info dict."""
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    ]
    for ref in (5, 6):
        objects.append((f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {WIDTH} {HEIGHT}] "
                        f"/Contents {ref} 0 R /Resources << /Font << /R 7 0 R /B 8 0 R >> >> >>").encode("ascii"))
    rows = paired_rows()
    for data in (setup_page(rows), results_page(rows)):
        objects.append(f"<< /Length {len(data)} >>\nstream\n".encode("ascii") + data + b"\nendstream")
    for face in ("Helvetica", "Helvetica-Bold"):
        objects.append(f"<< /Type /Font /Subtype /Type1 /BaseFont /{face} >>".encode("ascii"))
    objects.append(f"<< /Title {literal(TITLE)} /Author {literal(AUTHOR)} >>".encode("ascii"))
    body = bytearray(b"%PDF-1.4\n")
    xref = ["0000000000 65535 f \n"]
    for n, obj in enumerate(objects, 1):
        xref.append(f"{len(body):010d} 00000 n \n")
        body += f"{n} 0 obj\n".encode("ascii") + obj + b"\nendobj\n"
    end = len(body)
    body += (f"xref\n0 {len(xref)}\n{''.join(xref)}trailer\n"
             f"<< /Size {len(xref)} /Root 1 0 R /Info 9 0 R >>\nstartxref\n{end}\n%%EOF\n").encode("ascii")
    return bytes(body)


def build(output):
    bib = "".join(
        f"@techreport{{{key},\n  title = {{{title}}},\n  author = {{{AUTHOR}}},\n"
        f"  year = {{2024}},\n  abstract = {{{abstract}}}\n}}\n\n"
        for key, title, abstract in RECORDS
    )
    ris = "".join(
        f"TY  - RPRT\nTI  - {title}\nAU  - {AUTHOR}\nPY  - 2024\nAB  - {abstract}\nER  - \n\n"
        for _, title, abstract in RECORDS
    )
    files = {
        "nimbus-12.pdf": document(),
        "nimbus-12.bib": bib.encode("utf-8"),
        "nimbus-12.ris": ris.encode("utf-8"),
        "README.md": Path(__file__).with_name("README.md").read_text(encoding="utf-8").encode("utf-8"),
    }
    output.mkdir(exist_ok=True, parents=True)
    for name in files:
        if (output / name).exists():
            raise FileExistsError(output / name)
    for name, data in files.items():
        with (output / name).open("xb") as stream:
            stream.write(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="directory for the PDF, bibliography and guide")
    build(parser.parse_args().output)

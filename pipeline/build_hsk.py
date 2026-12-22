#!/usr/bin/env python3
"""Build site/data/hsk.json: word -> HSK level per the current HSK 3.0 exam syllabus.

The syllabus (新版HSK考试大纲, published November 2025, first exams 13 December 2026) has 11,000
words: 300 / 200 / 500 / 1000 / 1600 / 1800 for levels 1-6 and 5600 for levels 7-9, which it lists
jointly (stored here as level 7). It replaces both HSK 2.0 and the 2021 standard.

Two independent transcriptions are downloaded and merged, so a slip in one is covered by the other:
  - github.com/marpalo/hsk-vocabulary-dataset   data/hsk30-words-N.json (CC BY 4.0)
  - github.com/krmanik/HSK-3.0                  New HSK (2025)/HSK Words/HSK_Level_N_words.txt
A word listed at several levels (one per sense) gets the lowest. Optional parts are expanded:
有（一）点儿 -> 有点儿 and 有一点儿. Sense numbers (点1, 点2) are dropped.

Output: { "standard": "...", "levels": { "1": ["爱", ...], ..., "7": [...] } }
"""
from __future__ import annotations

import json
import re
import sys
import urllib.request
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "site" / "data"
LEVELS = ["1", "2", "3", "4", "5", "6", "7-9"]
COUNTS = {"1": 300, "2": 200, "3": 500, "4": 1000, "5": 1600, "6": 1800, "7-9": 5600}
MARPALO = "https://raw.githubusercontent.com/marpalo/hsk-vocabulary-dataset/main/data/hsk30-words-{n}.json"
KRMANIK = "https://raw.githubusercontent.com/krmanik/HSK-3.0/main/New%20HSK%20(2025)/HSK%20Words/HSK_Level_{n}_words.txt"
OPTIONAL = re.compile(r"[（(]([^）)]*)[）)]")
HAN = re.compile(r"[㐀-䶿一-鿿]+")


def variants(raw: str) -> list[str]:
    """Plain-Han spellings of one syllabus entry."""
    raw = re.sub(r"\d+", "", raw.strip())
    forms = {OPTIONAL.sub("", raw), OPTIONAL.sub(r"\1", raw)}
    return sorted(f for f in forms if HAN.fullmatch(f))


def fetch(url: str) -> str:
    with urllib.request.urlopen(url, timeout=120) as r:
        return r.read().decode("utf-8-sig")


def main() -> int:
    level_of: dict[str, int] = {}
    for n in LEVELS:
        a = [x["word"] for x in json.loads(fetch(MARPALO.format(n=n)))["items"]]
        b = [x for x in fetch(KRMANIK.format(n=n)).splitlines() if x.strip()]
        if len(a) != COUNTS[n]:
            raise SystemExit(f"level {n}: {len(a)} words, the syllabus has {COUNTS[n]}")
        va, vb = ({v for w in words for v in variants(w)} for words in (a, b))
        if va - vb:
            raise SystemExit(f"level {n}: the two sources disagree on {sorted(va - vb)}")
        for w in va | vb:
            level_of.setdefault(w, int(n[0]))
    levels: dict[str, list[str]] = {n[0]: [] for n in LEVELS}
    for w, lv in sorted(level_of.items()):
        levels[str(lv)].append(w)
    out = {"standard": "HSK 3.0 (November 2025 syllabus)", "levels": levels}
    (DATA / "hsk.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    mp = DATA / "manifest.json"
    manifest = json.loads(mp.read_text(encoding="utf-8"))
    manifest["files"]["hsk"] = "hsk.json"
    if not any(s["id"] == "hsk-2025" for s in manifest["sources"]):
        manifest["sources"].append({
            "id": "hsk-2025", "name": "HSK 3.0 word levels, November 2025 syllabus (transcription: chinese-typing-practice.com)",
            "license": "CC BY 4.0", "url": "https://chinese-typing-practice.com/data/", "kind": "levels", "synthetic": False})
    mp.write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print("hsk.json:", {k: len(v) for k, v in levels.items()})
    return 0


if __name__ == "__main__":
    sys.exit(main())

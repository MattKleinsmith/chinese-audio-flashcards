#!/usr/bin/env python3
"""Build site/data/dict.json: CC-CEDICT readings for words that have no audio entry.

words.json only covers words with a clip. Everything else the app can show (sentence tokens,
single characters, HSK words without audio, the user's words with imported progress) still needs
pinyin and a definition, so this script writes a compact dictionary for exactly that set:

    { "<simplified>": { "t": "<traditional>", "p": "<numeric pinyin>", "d": ["gloss", ...] }, ... }

Sources of the word set (each optional): site/data/sentences.json (tokens + characters),
pipeline/work/audio-cmn/lists/HSK2012_*.txt, site/data/user/progress.json (+ characters).
Words already in words.json are left out. pipeline/dict_extra.json adds hand-written entries for
studied words CC-CEDICT lacks ("w" = display form, e.g. 如果…的话). Needs only the standard
library plus `requests` (for the CEDICT download).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cedict as cedict_mod  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "site" / "data"
HAN = re.compile(r"^[㐀-䶿一-鿿豈-﫿]+$")


HSK_RAW = "https://raw.githubusercontent.com/hugolpz/audio-cmn/master/lists/HSK2012_{n}.txt"


def hsk_lists(hsk_dir: Path | None) -> list[str]:
    """HSK 1-6 list texts from the audio-cmn checkout if present, else fetched (and cached in
    pipeline/work/hsk/) so they are only downloaded once."""
    out: list[str] = []
    for n in range(1, 7):
        local = hsk_dir / f"HSK2012_{n}.txt" if hsk_dir else None
        if local and local.exists():
            out.append(local.read_text(encoding="utf-8"))
            continue
        cache = ROOT / "pipeline" / "work" / "hsk" / f"HSK2012_{n}.txt"
        if not cache.exists():
            try:
                import requests
                r = requests.get(HSK_RAW.format(n=n), timeout=60)
                r.raise_for_status()
                cache.parent.mkdir(parents=True, exist_ok=True)
                cache.write_text(r.text, encoding="utf-8")
            except Exception as e:  # noqa: BLE001
                print(f"warning: could not fetch HSK list {n}: {e}", file=sys.stderr)
                continue
        out.append(cache.read_text(encoding="utf-8"))
    return out


def wanted_words(data_dir: Path, hsk_dir: Path | None) -> set[str]:
    words: set[str] = set()
    sp = data_dir / "sentences.json"
    if sp.exists():
        for s in json.loads(sp.read_text(encoding="utf-8")):
            text = s.get("text", "")
            for a, b in s.get("tokens", []):
                words.add(text[a:b])
            words.update(text)
    for text in hsk_lists(hsk_dir):
        lines = text.splitlines()[1:]
        words.update(w.strip() for w in lines if w.strip())
    pp = data_dir / "user" / "progress.json"
    if pp.exists():
        for e in json.loads(pp.read_text(encoding="utf-8"))["words"]:
            words.add(e["s"])
            words.update(e["s"])
    return {w for w in words if HAN.match(w)}


def build(data_dir: Path, work_dir: Path, hsk_dir: Path | None) -> dict:
    cedict = cedict_mod.load(work_dir)
    have = set()
    wp = data_dir / "words.json"
    if wp.exists():
        have = {w["s"] for w in json.loads(wp.read_text(encoding="utf-8"))}
    out: dict[str, dict] = {}
    missing = 0
    wanted = wanted_words(data_dir, hsk_dir)
    words_p = {w["s"]: w.get("p", "") for w in json.loads(wp.read_text(encoding="utf-8"))} if wp.exists() else {}
    for w in sorted(wanted - have):
        chosen = cedict_mod.choose(w, cedict.get(w, []), None, resolve=cedict)
        if not chosen:
            missing += 1
            continue
        trad, pinyin, glosses = chosen
        entry = {"p": pinyin}
        if trad and trad != w:
            entry["t"] = trad
        if glosses:
            entry["d"] = glosses
        out[w] = entry
    # Every reading of heteronyms (重 zhòng "heavy" / chóng "again"), so the word popover can
    # show the reading used in the sentence first and the others below it.
    n_multi = 0
    for w in sorted(wanted):
        r = readings(w, cedict.get(w, []))
        if len(r) < 2:
            continue
        n_multi += 1
        entry = out.setdefault(w, {"p": words_p.get(w) or r[0]["p"]})
        entry["r"] = r
    out.update(json.loads((ROOT / "pipeline" / "dict_extra.json").read_text(encoding="utf-8")))
    print(f"dict: {len(out)} entries ({missing} wanted words not in CEDICT; {n_multi} with several readings)")
    return out


def readings(word: str, entries: list) -> list[dict]:
    """Distinct lowercase readings of `word` with cleaned glosses, common readings first.
    Readings that exist only as proper nouns (surnames, places) are dropped when others exist."""
    by_p: dict[str, dict] = {}
    for e in entries:
        p = e.pinyin.lower()
        if len(p.split()) != len(word):
            continue
        slot = by_p.setdefault(p, {"glosses": [], "common": False})
        slot["glosses"].extend(e.glosses)
        slot["common"] = slot["common"] or not e.proper_noun
    items = [(p, v) for p, v in by_p.items() if v["common"]] or list(by_p.items())
    out = []
    for p, v in items:
        d = cedict_mod.clean_glosses(v["glosses"])
        if d:
            out.append({"p": p, "d": d})
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--data-dir", default=str(DATA))
    ap.add_argument("--work-dir", default=str(ROOT / "pipeline" / "work"))
    ap.add_argument("--hsk-dir", default=str(ROOT / "pipeline" / "work" / "audio-cmn" / "lists"))
    args = ap.parse_args(argv)
    data_dir, work_dir = Path(args.data_dir), Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    d = build(data_dir, work_dir, Path(args.hsk_dir))
    out = data_dir / "dict.json"
    text = json.dumps(d, ensure_ascii=False, separators=(",", ":"))
    if out.exists() and out.read_text(encoding="utf-8") == text:
        print("dict.json unchanged")
    else:
        out.write_text(text, encoding="utf-8")
        print(f"wrote {out} ({len(text.encode('utf-8')) / 1024:.0f} KB)")
    mp = data_dir / "manifest.json"
    manifest = json.loads(mp.read_text(encoding="utf-8"))
    files = manifest.setdefault("files", {})
    if files.get("dict") != "dict.json":
        files["dict"] = "dict.json"
        mp.write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""Add word clips to the committed bundle: site/data/words.json, manifest.json and clips/words/.

    python3 pipeline/add_word_clips.py picks.json [entries.json]

picks.json is a list of {"w": word, "src": key of SOURCES, "speaker": id, "key": unique part of the
clip id, "path": audio file, "a": start s, "b": end s} (a/b optional: cut that span),
or {"w": word, "drop": clip id} to remove a clip. A new cut of a clip needs a new "key": phones cache
clips for good and remember reported ones by id.

entries.json is {word: {"p": pinyin, "t": traditional, "d": [glosses]}} for words that are not in
dict.json either (CC-CEDICT, through cedict.choose).

Real recordings come first: a machine voice is added only to a word without a human clip, and is
dropped as soon as one is added. Running it again with the same picks changes nothing. How the
picks were made is described in pipeline/README.md ("Words audio-cmn lacks").
"""
from __future__ import annotations

import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "site" / "data"
sys.path.insert(0, str(ROOT / "pipeline"))
from common import WORD_KBPS, WORD_RATE_HZ, encode_mp3, hex_cps, word_id  # noqa: E402

SOURCES = {
    "audio-cmn-syllabs": {
        "name": "audio-cmn syllables (Chen Wang)", "license": "CC BY-SA 4.0",
        "url": "https://github.com/hugolpz/audio-cmn", "synthetic": False, "tag": "cw"},
    "aishell3-words": {
        "name": "AISHELL-3 (words cut from sentences)", "license": "Apache-2.0",
        "url": "https://www.openslr.org/93/", "synthetic": False, "tag": "a3w"},
    # The speakers are added to the name in main(): CC BY-SA asks for credit.
    "lingua-libre": {
        "name": "Lingua Libre, via Wikimedia Commons", "license": "CC BY-SA 4.0",
        "url": "https://commons.wikimedia.org/wiki/Category:Lingua_Libre_pronunciation-cmn", "synthetic": False, "tag": "ll"},
    "lingua-libre-cc0": {
        "name": "Lingua Libre, via Wikimedia Commons", "license": "CC0",
        "url": "https://commons.wikimedia.org/wiki/Category:Lingua_Libre_pronunciation-cmn", "synthetic": False, "tag": "ll"},
    "kokoro": {
        "name": "Kokoro-82M v1.1-zh (machine voice)", "license": "Apache-2.0",
        "url": "https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh", "synthetic": True, "tag": "kk"},
}


def prepare(pick: dict, tmp: Path) -> Path:
    """Cut the span, fade its edges and level the volume (peak −3 dB)."""
    span = ""
    fades = ""
    if "a" in pick:
        n = pick["b"] - pick["a"]
        # Cut in the filter: "-ss" before an MP3 input lands up to 50 ms late, which cost words their
        # first consonant. A cut is already tight, so it is padded instead of silence-trimmed.
        span = f"atrim=start={pick['a']:.3f}:duration={n:.3f},asetpts=PTS-STARTPTS,"
        fades = f",afade=t=in:d=0.01,afade=t=out:st={max(0, n - 0.02):.3f}:d=0.02,adelay=40:all=1,apad=pad_dur=0.08"
    base = ["ffmpeg", "-hide_banner", "-nostdin", "-i", pick["path"]]
    log = subprocess.run([*base, "-af", f"{span}highpass=f=60,volumedetect", "-f", "null", "-"],
                         capture_output=True, text=True, check=True).stderr
    peak = float(log.split("max_volume:")[1].split("dB")[0])
    subprocess.run([*base, "-loglevel", "error", "-y", "-af",
                    f"{span}highpass=f=60,volume={-3 - peak:.1f}dB{fades}", "-ac", "1", str(tmp)], check=True)
    return tmp


def credit(src: str, words: list[dict]) -> str:
    """The speakers of a volunteer source, most clips first."""
    if not src.startswith("lingua-libre"):
        return ""
    n = Counter(c["speaker"] for w in words for c in w["clips"] if c["src"] == src)
    return f" (speakers: {', '.join(k for k, _ in n.most_common())})"


def main(picks_file: str, entries_file: str | None = None) -> None:
    dump = lambda p, x: p.write_text(json.dumps(x, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")  # noqa: E731
    words = json.loads((DATA / "words.json").read_text(encoding="utf-8"))
    dic = json.loads((DATA / "dict.json").read_text(encoding="utf-8"))
    entries = json.loads(Path(entries_file).read_text(encoding="utf-8")) if entries_file else {}
    manifest = json.loads((DATA / "manifest.json").read_text(encoding="utf-8"))
    by = {w["s"]: w for w in words}
    trad = {w["s"]: w["t"] for w in json.loads((DATA / "user" / "progress.json").read_text(encoding="utf-8"))["words"] if w.get("t")}
    synthetic = {k for k, v in SOURCES.items() if v["synthetic"]}
    tmp = DATA / "clips" / "tmp.wav"
    added = dropped = removed = 0
    # Human picks first, so that a machine voice never lands on a word that also gets a human one.
    picks = json.loads(Path(picks_file).read_text(encoding="utf-8"))
    gone = {p["drop"] for p in picks if "drop" in p}
    for p in sorted((p for p in picks if "drop" not in p), key=lambda p: p["src"] in synthetic):
        s, src = p["w"], p["src"]
        w = by.get(s)
        if w is None:
            e = entries.get(s) or dic[s]
            w = by[s] = {"id": word_id(s), "s": s, "t": trad.get(s) or e.get("t") or s, "p": e["p"].lower(), "d": e["d"][:3], "hsk": 0, "clips": []}
            words.append(w)
        human = [c for c in w["clips"] if c["src"] not in synthetic and c["id"] not in gone]
        if src in synthetic and human:
            continue
        cid = f"c_{SOURCES[src]['tag']}_{p['key']}_{hex_cps(s)}"
        if any(c["id"] == cid for c in w["clips"]):
            continue
        rel = f"clips/words/{cid}.mp3"
        ms = encode_mp3(prepare(p, tmp), DATA / rel, rate_hz=WORD_RATE_HZ, kbps=WORD_KBPS,
                        trim_silence="a" not in p)
        w["clips"].append({"id": cid, "src": src, "file": rel, "ms": ms, "speaker": p["speaker"]})
        added += 1
        if src not in synthetic:
            for c in [c for c in w["clips"] if c["src"] in synthetic]:
                (DATA / c["file"]).unlink(missing_ok=True)
                w["clips"].remove(c)
                dropped += 1
    # Drops come last, so that replacing a word's only clip keeps the word.
    for p in (p for p in picks if "drop" in p):
        for c in [c for c in by[p["w"]]["clips"] if c["id"] == p["drop"]]:
            (DATA / c["file"]).unlink(missing_ok=True)
            by[p["w"]]["clips"].remove(c)
            removed += 1
    tmp.unlink(missing_ok=True)
    words = [w for w in words if w["clips"]]
    used = {c["src"] for w in words for c in w["clips"]}
    manifest["sources"] = [x for x in manifest["sources"] if x["id"] not in SOURCES] + [
        {"id": k, "name": v["name"] + credit(k, words), "license": v["license"], "url": v["url"], "kind": "word",
         "synthetic": v["synthetic"]}
        for k, v in SOURCES.items() if k in used]
    manifest["counts"]["words"] = len(words)
    dump(DATA / "words.json", words)
    dump(DATA / "manifest.json", manifest)
    print(f"added {added} clips, dropped {dropped} machine clips, removed {removed}; {len(words)} words")


if __name__ == "__main__":
    main(*sys.argv[1:3])

#!/usr/bin/env python3
"""Add word clips to the committed bundle: site/data/words.json, manifest.json and clips/words/.

    python3 pipeline/add_word_clips.py picks.json

picks.json is a list of {"w": word, "src": key of SOURCES, "speaker": id, "key": unique part of the
clip id, "path": audio file, "a": start s, "b": end s} (a/b optional: cut that span).

Real recordings come first: a machine voice is added only to a word without a human clip, and is
dropped as soon as one is added. Running it again with the same picks changes nothing. How the
picks were made is described in pipeline/README.md ("Words audio-cmn lacks").
"""
from __future__ import annotations

import json
import subprocess
import sys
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
    "lingua-libre": {
        "name": "Lingua Libre volunteers, via Wikimedia Commons", "license": "CC BY-SA 4.0",
        "url": "https://commons.wikimedia.org/wiki/Category:Lingua_Libre_pronunciation-cmn",
        "synthetic": False, "tag": "ll"},
    "kokoro": {
        "name": "Kokoro-82M v1.1-zh (machine voice)", "license": "Apache-2.0",
        "url": "https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh", "synthetic": True, "tag": "kk"},
}


def prepare(pick: dict, tmp: Path) -> Path:
    """Cut the span, fade its edges and level the volume (peak −3 dB)."""
    span = []
    fades = ""
    if "a" in pick:
        n = pick["b"] - pick["a"]
        span = ["-ss", f"{pick['a']:.3f}", "-t", f"{n:.3f}"]
        fades = f",afade=t=in:d=0.01,afade=t=out:st={max(0, n - 0.02):.3f}:d=0.02"
    base = ["ffmpeg", "-hide_banner", "-nostdin", *span, "-i", pick["path"]]
    log = subprocess.run([*base, "-af", "highpass=f=60,volumedetect", "-f", "null", "-"],
                         capture_output=True, text=True, check=True).stderr
    peak = float(log.split("max_volume:")[1].split("dB")[0])
    subprocess.run([*base, "-loglevel", "error", "-y", "-af",
                    f"highpass=f=60,volume={-3 - peak:.1f}dB{fades}", "-ac", "1", str(tmp)], check=True)
    return tmp


def main(picks_file: str) -> None:
    dump = lambda p, x: p.write_text(json.dumps(x, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")  # noqa: E731
    words = json.loads((DATA / "words.json").read_text(encoding="utf-8"))
    dic = json.loads((DATA / "dict.json").read_text(encoding="utf-8"))
    manifest = json.loads((DATA / "manifest.json").read_text(encoding="utf-8"))
    by = {w["s"]: w for w in words}
    trad = {w["s"]: w["t"] for w in json.loads((DATA / "user" / "progress.json").read_text(encoding="utf-8"))["words"] if w.get("t")}
    synthetic = {k for k, v in SOURCES.items() if v["synthetic"]}
    tmp = DATA / "clips" / "tmp.wav"
    added = dropped = 0
    # Human picks first, so that a machine voice never lands on a word that also gets a human one.
    for p in sorted(json.loads(Path(picks_file).read_text(encoding="utf-8")), key=lambda p: p["src"] in synthetic):
        s, src = p["w"], p["src"]
        w = by.get(s)
        if w is None:
            e = dic[s]
            w = by[s] = {"id": word_id(s), "s": s, "t": trad.get(s, s), "p": e["p"], "d": e["d"][:3], "hsk": 0, "clips": []}
            words.append(w)
        human = [c for c in w["clips"] if c["src"] not in synthetic]
        if src in synthetic and human:
            continue
        cid = f"c_{SOURCES[src]['tag']}_{p['key']}_{hex_cps(s)}"
        if any(c["id"] == cid for c in w["clips"]):
            continue
        rel = f"clips/words/{cid}.mp3"
        ms = encode_mp3(prepare(p, tmp), DATA / rel, rate_hz=WORD_RATE_HZ, kbps=WORD_KBPS)
        w["clips"].append({"id": cid, "src": src, "file": rel, "ms": ms, "speaker": p["speaker"]})
        added += 1
        if src not in synthetic:
            for c in [c for c in w["clips"] if c["src"] in synthetic]:
                (DATA / c["file"]).unlink(missing_ok=True)
                w["clips"].remove(c)
                dropped += 1
    tmp.unlink(missing_ok=True)
    words = [w for w in words if w["clips"]]
    used = {c["src"] for w in words for c in w["clips"]}
    manifest["sources"] = [x for x in manifest["sources"] if x["id"] not in SOURCES] + [
        {"id": k, **{f: v[f] for f in ("name", "license", "url")}, "kind": "word", "synthetic": v["synthetic"]}
        for k, v in SOURCES.items() if k in used]
    manifest["counts"]["words"] = len(words)
    dump(DATA / "words.json", words)
    dump(DATA / "manifest.json", manifest)
    print(f"added {added} clips, dropped {dropped} machine clips; {len(words)} words")


if __name__ == "__main__":
    main(sys.argv[1])

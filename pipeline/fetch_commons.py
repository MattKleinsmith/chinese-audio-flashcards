#!/usr/bin/env python3
"""Download the Wikimedia Commons (Lingua Libre) recordings named in commons_list.json.

    python3 pipeline/fetch_commons.py            # about an hour; run it again to resume

Run this on a home or office connection: upload.wikimedia.org refuses bulk downloads from cloud
addresses. Standard library only. Files go one at a time, with a pause between them, and when the
server says to wait, the script waits as long as it asks. It writes to pipeline/incoming/commons/:

    index.json   one entry per file: word, speaker, title, source page, licence, author, sha1
    NNNN.mp3     the MP3 that Commons makes of the recording (NNNN.wav etc. if it has none)

Wikimedia asks scripts to say who runs them. If you want to, set FETCH_CONTACT to a web page or
e-mail address and it is added to the User-Agent; nothing personal is sent otherwise.
"""
from __future__ import annotations

import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = Path(os.environ.get("FETCH_OUT", HERE / "incoming" / "commons"))
API = os.environ.get("FETCH_API", "https://commons.wikimedia.org/w/api.php")
PAUSE = float(os.environ.get("FETCH_PAUSE", "1"))
CONTACT = os.environ.get("FETCH_CONTACT", "")
AGENT = f"audio-flashcards-fetch/1.0 ({CONTACT or 'personal study tool; one request at a time'})"
MAX_REFUSALS = 4


class Refused(Exception):
    pass


def get(url: str, data: dict | None = None) -> bytes:
    """One request. Honours Retry-After; raises Refused after MAX_REFUSALS refusals in a row."""
    body = urllib.parse.urlencode(data).encode() if data else None
    refusals = errors = 0
    while True:
        try:
            with urllib.request.urlopen(urllib.request.Request(url, body, {"User-Agent": AGENT}), timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code not in (429, 503):
                raise
            refusals += 1
            if refusals >= MAX_REFUSALS:
                raise Refused(f"HTTP {e.code} {refusals} times in a row") from e
            after = e.headers.get("Retry-After") or ""
            wait = int(after) + 1 if after.isdigit() else 60 * refusals
            print(f"  server asked to wait {wait} s", flush=True)
            time.sleep(wait)
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            errors += 1
            if errors >= 4:
                raise
            print(f"  {e}; trying again", flush=True)
            time.sleep(5 * errors)


def text(s: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", s or "")).strip()


def describe(rows: list[dict]) -> dict[int, dict]:
    """Licence, author and address of up to 50 files."""
    d = json.loads(get(API, {
        "action": "query", "format": "json", "formatversion": "2", "prop": "imageinfo",
        "iiprop": "url|sha1|extmetadata", "iiextmetadatafilter": "LicenseShortName|LicenseUrl|Artist",
        "titles": "|".join("File:" + r["title"] for r in rows)}))
    if "query" not in d:
        raise RuntimeError(f"unexpected API answer: {str(d)[:300]}")
    renamed = {x["from"]: x["to"] for x in d["query"].get("normalized", [])}
    pages = {p["title"]: p for p in d["query"]["pages"]}
    out = {}
    for r in rows:
        t = "File:" + r["title"]
        info = (pages.get(renamed.get(t, t), {}).get("imageinfo") or [None])[0]
        if not info:
            out[r["n"]] = {**r, "missing": True}
            continue
        m = {k: v.get("value", "") for k, v in (info.get("extmetadata") or {}).items()}
        out[r["n"]] = {**r, "page": info["descriptionurl"], "url": info["url"], "sha1": info["sha1"],
                       "license": text(m.get("LicenseShortName")), "licenseUrl": m.get("LicenseUrl", ""),
                       "author": text(m.get("Artist"))}
    return out


def fetch(e: dict) -> str:
    """Download one recording, return its file name."""
    base = e["url"].split("?")[0]
    name = base.rsplit("/", 1)[1]
    mp3 = base if name.lower().endswith(".mp3") else base.replace("/commons/", "/commons/transcoded/", 1) + f"/{name}.mp3"
    for url in dict.fromkeys((mp3, base)):
        try:
            data = get(url)
        except urllib.error.HTTPError as err:
            if err.code == 404:
                continue
            raise
        if len(data) < 500 or data.lstrip()[:1] == b"<":
            continue  # an error page, not audio
        file = f"{e['n']:04d}.{url.rsplit('.', 1)[1].lower()}"
        tmp = OUT / (file + ".part")
        tmp.write_bytes(data)
        tmp.replace(OUT / file)
        return file
    raise FileNotFoundError(base)


def main() -> int:
    rows = json.loads((HERE / "commons_list.json").read_text(encoding="utf-8"))
    OUT.mkdir(parents=True, exist_ok=True)
    index_file = OUT / "index.json"
    index = {e["n"]: e for e in json.loads(index_file.read_text(encoding="utf-8"))} if index_file.exists() else {}

    def save() -> None:
        tmp = index_file.with_suffix(".part")
        tmp.write_text("[\n" + ",\n".join(json.dumps(index[n], ensure_ascii=False) for n in sorted(index)) + "\n]\n", encoding="utf-8")
        tmp.replace(index_file)

    status = 0
    try:
        todo = [r for r in rows if r["n"] not in index]
        for i in range(0, len(todo), 50):
            index.update(describe(todo[i:i + 50]))
            save()
            print(f"licences: {len(index)} of {len(rows)}", flush=True)
            time.sleep(PAUSE)
        todo = [e for e in (index[r["n"]] for r in rows) if not e.get("missing") and not (e.get("file") and (OUT / e["file"]).exists())]
        for i, e in enumerate(todo, 1):
            try:
                e["file"] = fetch(e)
                e.pop("error", None)
            except (FileNotFoundError, urllib.error.HTTPError) as err:
                e["error"] = str(err)
            if i % 25 == 0 or i == len(todo):
                save()
                print(f"files: {i} of {len(todo)}", flush=True)
            time.sleep(PAUSE)
    except Refused as err:
        print(f"Stopped: {err}. What is downloaded is kept. Wait an hour or more, then run this again.")
        status = 2
    finally:
        save()
    got = sum(1 for e in index.values() if e.get("file"))
    print(f"{got} of {len(rows)} files downloaded; {sum(1 for e in index.values() if e.get('missing'))} no longer exist; "
          f"{sum(1 for e in index.values() if e.get('error'))} failed")
    return status


if __name__ == "__main__":
    sys.exit(main())

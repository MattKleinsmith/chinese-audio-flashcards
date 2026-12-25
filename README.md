# 听力卡 · Listening Cards

Flashcards for Chinese that track reading and listening separately. The clips are recordings of
**native speakers** (a machine voice only for the few words without a recording): single words, or short sentences built from words you already know, so
you can do a few reps while waiting in line.

**Live app:** https://mattkleinsmith.github.io/chinese-audio-flashcards/

- A static PWA with no server and no account. All progress lives in your browser (IndexedDB).
- The audio can be replayed, but the app never shows a clip's duration, a seek bar or a waveform.
  That way you cannot learn "the 1.3 s one is 图书馆".
- Scheduling is SM-2 with learning steps, graded Again / Hard / Good / Easy.
- Once installed it works offline for cards you have already played.

## Using it

1. **Import your vocab**: in the app go to *Import* → *Choose files…*. Any CSV/TSV/TXT works: columns are detected
   automatically, and you can fix the mapping in the preview. Imports add up across files,
   and importing the same file again changes nothing.
   No export? Use **Quick start with HSK levels**.
2. **Study**: tap one of the three modes (below). Audio plays automatically. The big
   button pauses and resumes. For a word, ↺ replays it and 0.25× replays it slowly once. For a
   sentence, the row restarts the clip (↺), jumps back 2 s (tap
   repeatedly to go further), and has a 0.25× toggle that slows the clip right down with the
   pitch preserved. Tap *Show answer* to see the card, then grade yourself. When you stop (← or swipe back), a summary shows
   the cards done, accuracy and time spent. Keyboard: space
   play/pause, ← back 2 s, r restart, s 0.25×, 1–4 grade,
   z or Backspace undo, h hint. **Hint** (front of the card) reveals the pinyin of one more syllable per tap, as spoken; tap a
   revealed syllable to see its character. Hints used are recorded in the activity log. The ↶ button brings back the previous card, revealed, with its grade
   reverted, handy for showing someone the card you just did.
3. Tap any word in a revealed sentence to see its definition, or add it to your vocab.
4. **Back up** from Settings → *Export everything*. Everything is stored in this browser only.

On a phone, use *Add to Home Screen* so it runs full-screen. The full manual test script is in
[docs/TESTING.md](docs/TESTING.md).

## The three modes

| Mode | Front | Then | Which words |
|---|---|---|---|
| **Read words** | characters, silent | pinyin and audio, then the meaning | your vocab, plus new words |
| **Hear words** | audio of a word | characters, pinyin and meaning | your vocab words that have a recording |
| **Hear sentences** | audio of a sentence | the sentence, tappable word by word | sentences whose words you passed in Hear words |

Reading and listening are tracked separately: knowing a word by sight counts for nothing in *Hear
words*, which starts at zero. A word is *passed by ear* once it leaves its learning steps (Good
twice, or Easy once), and stays passed if you later miss it. Hear words introduces *New words to hear
per day* (default 20), starting with those that complete a sentence you can already read. Words
without a recording cannot be tested by ear, so sentences count them as known once they are in your
vocab.

The home page shows how far along each mode is: HSK words passed by sight out of the whole syllabus
(levels 1 to 9; words outside it are shown as *extra*), words passed by ear out of those passed by sight,
and sentences unlocked out of all sentences.

### Tones that change in speech

Where speech replaces the written tone (不用 bù → bú, 一起 yī → yì, 可以 kě → ké), the written
syllable is struck through and the spoken one follows it. Words use the standard rules
(`site/js/sandhi.js`); sentences show what the speaker in the recording actually said.

### New words to read

- **Reviews come first.** No new word is shown while any word is due.
- **New words per day** is set in Settings (default 8) and applies once the reviews are done.
- **Which new words:** only words that unlock a sentence, meaning the one word missing from a sentence
  you otherwise know. Among those, the lowest HSK level goes first, starting at *New words start at*
  (default HSK 2), then the word that unlocks the most sentences. When no word unlocks a sentence by
  itself, the app picks from the sentences that are closest to unlocking. A new word joins your vocab
  when you first grade it.
- **HSK levels** follow the current HSK 3.0 syllabus (November 2025; first exams 13 December 2026).
  They live in `site/data/hsk.json`, built by `pipeline/build_hsk.py`.

### Progress carried over from Hack Chinese

The daily Hack Chinese sync is gone. Its final state is `site/data/user/progress.json`: each word's
interval and due date, reconstructed from the history of the daily exports. The app imports it once
per device. Words that never changed while the sync ran have an estimated due date, because the
export did not include review dates. The file is committed, so in a public repo the list is public.

## GitHub Pages

Two deploys run on every push to `main`: `.github/workflows/pages.yml` and GitHub's own "Deploy from
a branch". The last one to finish wins, so both publish the same layout: the app under `/site/`, and
the root `index.html`, which redirects there. The Actions deploy also stamps the short git SHA into the service worker and
into Settings → About.

## Development

```sh
npm install            # dev-only: Playwright (the app itself has no dependencies)
npm run serve          # http://localhost:8080 serving site/ (MIME types + Range support)
npm run serve:fixture  # same, but with the tiny test bundle in tests/fixtures/data
npm test               # unit tests (node:test) + headless e2e smoke test (Playwright)
```

- `site/` is the whole deployable app: vanilla ES modules, no framework, no bundler, no build
  step. `scripts/serve.mjs --data-dir <dir>` serves another data bundle at `/data/`.
- The e2e test uses `site/data` if it exists, otherwise `tests/fixtures/data`
  (`npm run fixture` regenerates the fixture, and needs ffmpeg via `imageio-ffmpeg`). CI
  installs Chromium with `npx playwright install --with-deps chromium`.
- Opening `site/index.html` straight from `file://` is not supported for real use. Browsers
  block ES modules and `fetch` there, so the page shows a hint to use `npm run serve`. The
  service worker only registers over http(s).

Layout:

```
site/            index.html, sw.js, manifest.webmanifest, css/, icons/
site/js/         main.js (router) · db.js (IndexedDB) · data.js · state.js · importer.js
                 scheduler.js · queue.js · audio.js · pinyin.js · util.js · screens/*.js
site/data/       generated audio bundle (manifest.json, words.json, sentences.json, clips/)
pipeline/        Python pipeline that builds site/data (see pipeline/README.md)
tests/unit/      importer, scheduler, pinyin, queue, data-contract tests
tests/e2e/       smoke.mjs (Playwright, 390×844 headless Chromium)
docs/PLAN.md     the full specification
```

## Rebuilding the audio bundle

`site/data/` is generated by the Python pipeline in `pipeline/`: CC-CEDICT + audio-cmn word
clips + AISHELL-3 sentence clips. See [pipeline/README.md](pipeline/README.md) for venv setup,
the exact build command and how to do a larger local build. The app reads the bundle through
the data contract in [docs/PLAN.md §4](docs/PLAN.md). Clip URLs are `manifest.baseUrl` (or
`./data/`) + `clip.file`, so the clips can be moved to another host without code changes.

## Audio and data sources (attribution)

| Source | Used for | Licence |
|---|---|---|
| [audio-cmn](https://github.com/hugolpz/audio-cmn): recordings by **Yue Tan** for the Shtooka project | word clips | CC BY-SA 4.0 |
| [AISHELL-3](https://www.openslr.org/93/) (OpenSLR SLR93), Beijing Shell Shell Technology Co., Ltd. | sentence clips (218 native speakers) | Apache-2.0 |
| [HSK Vocabulary Dataset](https://chinese-typing-practice.com/data/) (chinese-typing-practice.com), checked against [krmanik/HSK-3.0](https://github.com/krmanik/HSK-3.0) | HSK 3.0 word levels | CC BY 4.0 |
| [CC-CEDICT](https://www.mdbg.net/chinese/dictionary?page=cc-cedict) | definitions, traditional forms, pinyin | CC BY-SA 4.0 |

The clips have been trimmed and re-encoded to MP3. These attributions also appear in the app
under Settings → About, which lists `manifest.sources`.

// smoke.mjs — end-to-end smoke test (PLAN §8.2). Plain Node + Playwright library, headless
// Chromium, mobile viewport 390×844. Serves site/ with scripts/serve.mjs; uses the real bundle
// in site/data if site/data/manifest.json exists, otherwise the fixture in tests/fixtures/data.
//
//   node tests/e2e/smoke.mjs            (npm run test:e2e)
//   E2E_DATA_DIR=path node tests/e2e/smoke.mjs   to force a data dir
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startServer } from '../../scripts/serve.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DATA_DIR = process.env.E2E_DATA_DIR
  ? resolve(process.env.E2E_DATA_DIR)
  : existsSync(join(REPO, 'site/data/manifest.json')) ? join(REPO, 'site/data') : join(REPO, 'tests/fixtures/data');

// Selectors that would reveal clip length — none may exist on the study screen (hard requirement).
const FORBIDDEN = '[data-testid=duration], .progress, input[type=range], audio[controls], progress, meter';
const VIEWPORT = { width: 390, height: 844 };

let checks = 0;
const step = (msg) => console.log(`\n▶ ${msg}`);
const ok = (msg) => { checks++; console.log(`  ✓ ${msg}`); };

async function launch() {
  try {
    return await chromium.launch({ headless: true });
  } catch (err) {
    // Fallback for environments with a preinstalled Chromium (see PLAN §1.7).
    const exe = '/opt/pw-browsers/chromium';
    if (!existsSync(exe)) throw err;
    console.warn(`default launch failed (${err.message.split('\n')[0]}); using ${exe}`);
    return chromium.launch({ headless: true, executablePath: exe });
  }
}

async function noHorizontalScroll(page, where) {
  const w = await page.evaluate(() => document.scrollingElement.scrollWidth);
  assert.ok(w <= VIEWPORT.width, `${where}: page is ${w}px wide (horizontal scroll)`);
}

async function toastText(page, previous = null) {
  await page.waitForFunction((prev) => {
    const el = document.querySelector('#toast');
    return el && !el.hidden && el.textContent && el.textContent !== prev;
  }, previous, { timeout: 5000 });
  return page.textContent('#toast');
}

async function main() {
  const words = JSON.parse(readFileSync(join(DATA_DIR, 'words.json'), 'utf8'));
  const hskFile = join(DATA_DIR, 'hsk.json'); // replaces the levels in words.json when present
  const hsk = existsSync(hskFile) ? JSON.parse(readFileSync(hskFile, 'utf8')).levels : null;
  const inHsk12 = (w) => (hsk ? hsk[1].includes(w.s) || hsk[2].includes(w.s) : w.hsk === 1 || w.hsk === 2);
  const { server, url } = await startServer({ port: 0, dataDir: DATA_DIR, quiet: true, userData: false }); // step 11 mocks the progress file itself
  console.log(`e2e: serving ${url} with data from ${DATA_DIR} (${words.length} words)`);
  const browser = await launch();
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: VIEWPORT, isMobile: true, hasTouch: true, acceptDownloads: true });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => d.accept());
    const clipResponses = [];
    page.on('response', (r) => { if (/\.mp3(\?|$)/.test(r.url())) clipResponses.push({ url: r.url(), status: r.status() }); });

    step('1. Open / → empty state');
    await page.goto(url);
    await page.waitForSelector('[data-testid=empty-state]');
    ok('empty state shown');
    await noHorizontalScroll(page, 'home');

    step('2. Import pasted TSV → preview → import');
    await page.click('[data-testid=cta-import]');
    await page.waitForSelector('[data-testid=import-text]');
    await page.fill('[data-testid=import-text]', '学习\t xué xí\t to study\n朋友\tpéng you\tfriend\n图书馆');
    await page.click('[data-testid=import-preview-btn]');
    await page.waitForSelector('[data-testid=preview-row]');
    assert.equal(await page.locator('[data-testid=preview-row]').count(), 3);
    ok('preview shows 3 rows');
    assert.equal(await page.inputValue('[data-testid=map-s]'), '0');
    assert.equal(await page.inputValue('[data-testid=map-p]'), '1');
    assert.equal(await page.inputValue('[data-testid=map-d]'), '2');
    assert.equal(await page.inputValue('[data-testid=map-t]'), '');
    ok('column mapping: s=col1, p=col2, d=col3');
    const firstRow = await page.locator('[data-testid=preview-row]').first().innerText();
    assert.match(firstRow, /学习[\s\S]*xué xí[\s\S]*to study/);
    await noHorizontalScroll(page, 'import');
    await page.click('[data-testid=import-confirm]');
    const t1 = await toastText(page);
    assert.match(t1, /\b3\b/, `toast "${t1}" mentions 3`);
    ok(`toast: "${t1.trim()}"`);

    step('3. Quick-add HSK 1 → home shows word cards');
    await page.check('[data-testid=hsk-1]');
    await page.click('[data-testid=hsk-add]');
    const t2 = await toastText(page, t1);
    ok(`toast: "${t2.trim()}"`);
    await page.goto(url + '#/');
    await page.waitForSelector('[data-testid=tile-sentences]');
    assert.deepEqual(await page.$$eval('.tile', (t) => t.map((x) => x.dataset.testid)), ['tile-words', 'tile-listen', 'tile-sentences']);
    const size = page.viewportSize();
    await page.setViewportSize({ width: 375, height: 640 });
    assert.ok(await page.evaluate(() => (document.getElementById('app').scrollHeight <= document.getElementById('app').clientHeight)), 'home fits a small phone without scrolling');
    await page.setViewportSize(size);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.tile')].every((t) => {
      const r = t.getBoundingClientRect();
      return [[8, 8], [r.width - 8, r.height - 8]].every(([x, y]) => document.elementFromPoint(r.left + x, r.top + y)?.closest('.tile-start'));
    })), 'the whole card is the button');
    await page.click('[data-testid=nav-menu]');
    assert.ok(await page.isVisible('[data-testid=nav-import]') && await page.isVisible('[data-testid=nav-vocab]'), 'import and vocabulary are in the menu');
    await page.click('[data-testid=nav-settings]');
    await page.waitForFunction(() => location.hash === '#/settings' && document.getElementById('nav-menu-items').hidden);
    await page.goto(url + '#/');
    await page.waitForSelector('[data-testid=tile-words]');
    assert.match(await page.textContent('[data-testid=stat-listen]'), /^0\/0$/, 'nothing to catch up with by ear before a word is passed by sight');
    assert.equal((await page.textContent('[data-testid=stat-sentences]')).trim().split('/')[0], '0', 'no sentences before any word is passed by ear');
    assert.match(await page.textContent('[data-testid=tile-sentences]'), /^句Hear sentences›0\/[\d,]+ unlocked$/, 'the sentences card only shows how many are unlocked');
    assert.match(await page.textContent('[data-testid=tile-listen]'), /^听Hear words›0\/0 sight words passed by ear$/, 'the hear words card only shows how far it has caught up');
    const chain = await page.$$eval('.tiles > *', (els) => els.map((e) => [e.dataset.testid, e.getBoundingClientRect().top, e.getBoundingClientRect().bottom]));
    assert.deepEqual(chain.map((c) => c[0]), ['tile-words', 'unlocks-link', 'tile-listen', 'unlocks-link', 'tile-sentences']);
    assert.ok(chain.every((c, i) => !i || Math.abs(c[1] - chain[i - 1][2]) < 1), 'the lines touch the cards: read → hear → sentences');
    if (hsk) assert.deepEqual(await page.locator('[data-testid=hsk-levels] .level > span:first-child').allTextContents(), [1, 2, 3, 4, 5, 6, '7–9'].map((n) => `HSK ${n}`), 'a bar per HSK level');
    if (hsk) assert.equal(await page.locator('.level-count').first().textContent(), `0/${hsk[1].length}`, 'with its word count');
    assert.equal(await page.textContent('[data-testid=stat-sight]'), `0/${hsk ? new Set(Object.values(hsk).flat()).size.toLocaleString('en') : 0}`, 'read words counts towards the whole syllabus');
    const due = Number(await page.textContent('[data-testid=due-words]'));
    const fresh = Number(await page.textContent('[data-testid=new-words]'));
    assert.ok(due + fresh > 0, `words due+new = ${due}+${fresh}`);
    ok(`three modes, listening at 0; Read words: ${due} due · ${fresh} new`);

    step('4. Study a word card');
    await page.click('[data-testid=start-words]');
    await page.waitForSelector('[data-testid=word-front]');
    const front = (await page.textContent('[data-testid=word-front]')).trim();
    assert.match(front, /\p{Script=Han}/u);
    assert.equal(await page.locator('[data-testid=replay], [data-testid=transport]').count(), 0, 'no audio controls on the front of a word');
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => document.querySelector('audio').paused), true, 'the front is silent');
    await noHorizontalScroll(page, 'word front');
    ok(`word front shows ${front}, silently`);
    const hanziTop = (id) => page.evaluate((q) => document.querySelector(`[data-testid=${q}]`).getBoundingClientRect().top, id);
    const frontTop = await hanziTop('word-front');
    await page.evaluate(() => { const a = document.querySelector('audio'); const play = a.play; window.__first = 0; a.play = function () { window.__first++; return play.call(this); }; });
    assert.equal((await page.textContent('.actions')).trim(), 'Show answer', 'one button');
    await page.click('[data-testid=reveal]');
    for (const id of ['replay', 'meaning', 'grade-good']) await page.waitForSelector(`[data-testid=${id}]`);
    assert.equal(await page.locator('[data-testid=card-area] .pinyin').count(), 1, 'one tap shows the pinyin too');
    assert.equal(await page.evaluate(() => window.__first), 1, 'and plays the word once');
    assert.equal(await hanziTop('answer-hanzi'), frontTop, 'showing the answer moves nothing');
    ok('characters → one tap → pinyin, audio and meaning');
    assert.equal(await page.locator(FORBIDDEN).count(), 0, 'no duration / seek / progress UI');
    const audio = page.locator('audio');
    assert.equal(await audio.count(), 1, 'exactly one <audio> element');
    assert.equal(await audio.getAttribute('controls'), null, '<audio> has no controls attribute');
    ok('no duration/seek UI; single <audio> without controls');
    assert.match(await page.getAttribute('[data-testid=replay]', 'aria-label'), /^(Play|Pause|Resume) audio$/);
    // A word has two controls: restart, and one slow replay (natural speed again afterwards).
    assert.deepEqual(await page.$$eval('[data-testid=transport] button', (b) => b.map((x) => x.dataset.testid)), ['restart', 'speed-slow']);
    const rate = () => page.evaluate(() => document.querySelector('audio').playbackRate);
    const plays = await page.evaluate(() => { const a = document.querySelector('audio'); window.__plays = 0; const play = a.play; a.play = function () { window.__plays++; return play.call(this); }; return window.__plays; });
    await page.click('[data-testid=speed-slow]');
    assert.deepEqual([await rate(), await page.evaluate(() => window.__plays)], [0.25, plays + 1], '0.25× replays the word slowly');
    await page.click('[data-testid=speed-slow]');
    assert.deepEqual([await rate(), await page.evaluate(() => window.__plays)], [0.25, plays + 2], 'and again: a button, not a toggle');
    await page.click('[data-testid=restart]');
    assert.equal(await rate(), 1, 'restart plays at natural speed');
    ok('word controls: ↺ and a 0.25× replay button');
    // Pause / resume via the big button (headless Chromium has no audio output, but state flows).
    await page.evaluate(() => document.querySelector('audio').dispatchEvent(new Event('playing')));
    await page.waitForFunction(() => document.querySelector('[data-testid=replay]').getAttribute('aria-label') === 'Pause audio');
    await page.click('[data-testid=replay]');
    await page.waitForFunction(() => document.querySelector('[data-testid=replay]').getAttribute('aria-label') === 'Resume audio');
    assert.match(await page.textContent('[data-testid=replay]'), /Paused/);
    ok('play → pause');
    await page.waitForFunction(() => document.querySelector('audio').src.endsWith('.mp3'));
    const src = await page.evaluate(() => document.querySelector('audio').src);
    ok(`audio.src = …${src.slice(-40)}`);
    await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => e.name.endsWith('.mp3')));
    await page.waitForTimeout(300);
    const clipOk = clipResponses.filter((r) => r.url === src && (r.status === 200 || r.status === 206));
    assert.ok(clipOk.length > 0, `clip request succeeded: ${JSON.stringify(clipResponses.slice(0, 5))}`);
    ok(`clip request returned ${clipOk[0].status}`);
    await noHorizontalScroll(page, 'study back');
    assert.equal(await page.locator('[data-testid=card-label]').count(), 0, 'no kind/gender label on the card');
    const hanzi = (await page.textContent('[data-testid=answer-hanzi]')).trim();
    assert.equal(hanzi, front);
    ok(`revealed hanzi: ${hanzi}`);
    assert.equal(await page.locator(FORBIDDEN).count(), 0, 'no duration / seek UI on the back');
    assert.ok(await page.isVisible('[data-testid=replay]'), 'replay still visible on back');
    const goodLabel = await page.textContent('[data-testid=grade-good]');
    assert.match(goodLabel, /Good\s*10m/);
    await page.click('[data-testid=grade-good]');
    await page.waitForFunction(() => /^1\//.test(document.querySelector('[data-testid=session-count]')?.textContent || ''));
    ok('graded Good; session count 1/…');
    assert.equal((await page.evaluate(() => window.__clf.debug())).reviews, 1);
    await page.click('[data-testid=undo]');
    await page.waitForFunction(() => /^0\//.test(document.querySelector('[data-testid=session-count]')?.textContent || ''));
    await page.waitForSelector('[data-testid=answer-hanzi]');
    assert.equal((await page.textContent('[data-testid=answer-hanzi]')).trim(), hanzi, 'undo shows the same card, revealed');
    assert.equal((await page.evaluate(() => window.__clf.debug())).reviews, 0, 'review-log row removed');
    assert.equal(await page.getAttribute('[data-testid=undo]', 'disabled'), '', 'nothing more to undo');
    ok('undo went back to the previous card and reverted the grade');
    await page.click('[data-testid=grade-good]');
    await page.waitForFunction(() => /^1\//.test(document.querySelector('[data-testid=session-count]')?.textContent || ''));

    step('4b. Activity & local data screen');
    await page.goto(url + '#/settings');
    await page.click('[data-testid=open-activity]');
    await page.waitForSelector('[data-testid=ls-log] li');
    assert.match(await page.textContent('[data-testid=ls-db]'), /IndexedDB/);
    assert.match(await page.textContent('[data-testid=ls-reviews]'), /Reviews logged\s*1$/);
    assert.match(await page.textContent('[data-testid=ls-today]'), /1 review · 1 card · 0 again/);
    assert.match(await page.textContent('[data-testid=ls-vocab]'), /Vocab words/);
    assert.match(await page.textContent('[data-testid=ls-log] li'), /good/);
    assert.match(await page.textContent('[data-testid=ls-usage]'), /of/);
    ok('Activity screen shows DB mode, counts, today, and the review log');

    step('5. Reload → progress persisted');
    await page.reload();
    await page.waitForFunction(() => window.__clf && window.__clf.debug);
    await page.goto(url + '#/');
    await page.waitForSelector('[data-testid=tile-words]');
    assert.doesNotMatch(await page.textContent('main'), /today/i, 'home does not show what was done today');
    await page.click('[data-testid=nav-menu]');
    await page.click('[data-testid=nav-activity]');
    await page.waitForSelector('[data-testid=ls-today]');
    assert.match(await page.textContent('[data-testid=today-words]'), /Read words\s*1 review · 1 card · 0 again$/);
    assert.match(await page.textContent('[data-testid=today-listen]'), /Hear words\s*none$/);
    ok('today\'s reviews are in ≡ → Activity, per mode, and survive a reload');
    await page.goto(url + '#/');
    await page.waitForSelector('[data-testid=tile-words]');
    const dbg = await page.evaluate(() => window.__clf.debug());
    assert.equal(dbg.dbMode, 'idb');
    assert.ok(dbg.reviews >= 1, `reviews = ${dbg.reviews}`);
    assert.ok(dbg.cards >= 1, `cards = ${dbg.cards}`);
    assert.ok(dbg.stats.words.due >= 1, 'the Good card is due again today (10 min step)');
    ok(`after reload: ${dbg.vocab} vocab, ${dbg.cards} cards, ${dbg.reviews} reviews, ${dbg.stats.words.due} words due`);

    step('6. Sentence card');
    await page.goto(url + '#/import');
    await page.check('[data-testid=hsk-2]');
    await page.click('[data-testid=hsk-add]');
    await toastText(page);
    await page.goto(url + '#/study/listen');
    await page.waitForSelector('[data-testid=replay]');
    assert.equal(await page.locator('[data-testid=word-front], [data-testid=answer-hanzi]').count(), 0, 'nothing written on the front');
    await page.click('[data-testid=reveal]');
    await page.waitForSelector('[data-testid=answer] [data-testid=meaning]');
    await page.click('[data-testid=grade-easy]');
    await page.waitForFunction(() => /^1\//.test(document.querySelector('[data-testid=session-count]')?.textContent || ''));
    const afterEar = (await page.evaluate(() => window.__clf.debug())).stats;
    assert.equal(afterEar.listen.passed, 1);
    ok('listening card: audio front, full back; passing it counts 1 by ear');
    // Stopping partway: ← and the back gesture both show the summary first.
    await page.waitForTimeout(1100);
    await page.click('[data-testid=study-back]');
    await page.waitForSelector('[data-testid=summary]');
    assert.equal(await page.textContent('[data-testid=summary-done]'), '1');
    assert.match(await page.textContent('[data-testid=summary-time]'), /[1-9]/, 'time spent is shown');
    await page.click('[data-testid=keep-going]');
    await page.waitForSelector('[data-testid=reveal]');
    await page.waitForTimeout(300);
    const heard = await page.evaluate(() => {
      window.__starts = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { window.__starts.push([this.src, this.currentTime]); return play.call(this); };
      return document.querySelector('audio').src;
    });
    await page.click('[data-testid=reveal]');
    await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(() => window.__starts), [[heard, 0]], 'showing the word plays the same recording once more, from the start');
    ok('hearing a word: it plays again when the answer is shown');
    await page.click('[data-testid=grade-good]');
    await page.waitForSelector('[data-testid=reveal]');
    await page.evaluate(() => history.back());
    await page.waitForSelector('[data-testid=summary]');
    assert.equal(await page.textContent('[data-testid=summary-done]'), '2');
    await page.click('[data-testid=study-home]');
    await page.waitForSelector('[data-testid=tile-listen]');
    ok('leaving a session shows the summary with time spent; Keep going resumes');
    // Pass every other word by ear, so sentences have something to work with.
    await page.evaluate(async () => {
      const { state } = window.__clf.app;
      for (const v of state.vocab.values()) {
        const w = state.wordFor(v.s);
        if (w && w.clips.length) await state.saveCard({ cardId: `listen:${w.id}`, kind: 'listen', ref: w.id, createdAt: 1, state: { status: 'review', interval: 9, ease: 2.5, reps: 2, lapses: 0, step: 0, lapseIvl: null, lastReview: Date.now(), due: Date.now() + 9 * 86400e3 } });
      }
    });
    await page.goto(url + '#/study/sentences');
    await page.waitForSelector('[data-testid=replay], [data-testid=summary]');
    if (await page.locator('[data-testid=summary]').count()) {
      console.log('  (no sentences at threshold 0; setting threshold 2)');
      await page.goto(url + '#/settings');
      await page.selectOption('[data-testid=set-threshold]', '2');
      await page.goto(url + '#/study/sentences');
      await page.waitForSelector('[data-testid=replay], [data-testid=summary]');
    }
    assert.ok(await page.isVisible('[data-testid=replay]'), '≥ 1 sentence unlocked');
    // One control row: restart, back 2 s, 0.25× toggle; none of them shows time.
    assert.deepEqual(await page.$$eval('[data-testid=transport] button', (b) => b.map((x) => x.dataset.testid)), ['restart', 'rewind-2', 'speed-slow'], 'restart, −2s and 0.25× only');
    assert.match(await page.locator('[data-testid=transport]').innerText(), /↺\s*−2s\s*0\.25×/);
    await page.click('[data-testid=speed-slow]');
    await page.waitForFunction(() => Math.abs(document.querySelector('audio').playbackRate - 0.25) < 1e-6);
    assert.equal(await page.getAttribute('[data-testid=speed-slow]', 'aria-checked'), 'true');
    assert.equal(await page.evaluate(() => document.querySelector('audio').preservesPitch !== false), true, 'pitch preserved');
    await page.click('[data-testid=speed-slow]');
    await page.waitForFunction(() => document.querySelector('audio').playbackRate === 1);
    assert.equal(await page.getAttribute('[data-testid=speed-slow]', 'aria-checked'), 'false');
    ok('control row (↺, −2s, 0.25×) works: toggle on → 0.25×, off → 1×');
    await page.evaluate(() => document.querySelector('audio').dispatchEvent(new Event('playing')));
    await page.waitForFunction(() => document.querySelector('[data-testid=replay]').getAttribute('aria-label') === 'Pause audio');
    await page.click('[data-testid=replay]');
    await page.click('[data-testid=rewind-2]'); // rewinding while paused stays paused
    assert.equal(await page.getAttribute('[data-testid=replay]', 'aria-label'), 'Resume audio');
    ok('pause → rewind keeps paused state');
    assert.equal(await page.locator('[data-testid=card-label]').count(), 0, 'no kind/gender label on the card');
    assert.equal(await page.locator(FORBIDDEN).count(), 0);
    // Hints: one syllable of pinyin per tap; tapping a syllable shows its character.
    const firstCp = await page.evaluate(() => { const s = window.__clf.app.data.sentencesById.get(window.__clf.app.session.cardId.slice('sentence:'.length)); return { c: s.chars, n: s.chars.length }; });
    assert.equal(await page.locator('[data-testid=hint-syl]').count(), 0, 'no hints before asking');
    const replayTop = async () => page.evaluate(() => document.querySelector('[data-testid=replay]').getBoundingClientRect().top);
    const topBefore = await replayTop();
    await page.click('[data-testid=hint]');
    await page.click('[data-testid=hint]');
    assert.equal(await page.locator('[data-testid=hint-syl]').count(), 2, 'two taps → two syllables');
    assert.equal(await replayTop(), topBefore, 'hints do not move the play button');
    assert.doesNotMatch(await page.textContent('[data-testid=hint-strip]'), /\p{Script=Han}/u, 'pinyin only until a syllable is tapped');
    await page.locator('[data-testid=hint-syl]').first().click();
    assert.equal((await page.locator('[data-testid=hint-syl] .hint-hz').first().textContent()), firstCp.c[0], 'tapped syllable shows its character');
    assert.equal(await page.locator('[data-testid=answer]').count(), 0, 'hints never reveal the answer');
    ok('hint shows one syllable of pinyin per tap; tapping a syllable shows its character');
    ok('sentence card shown, no duration UI');
    await page.click('[data-testid=reveal]');
    await page.waitForSelector('[data-testid=sentence] .tok');
    assert.equal(await page.locator('[data-testid=translation]').count(), 0, 'translation hidden by default');
    assert.equal(await page.locator('[data-testid=sentence] .py').count(), 0, 'pinyin hidden by default');
    assert.equal(await page.locator('[data-testid=sentence] .hz[class*=" t"]').count(), 0, 'no tone colours by default');
    assert.ok(await page.locator('[data-testid=sentence].unspaced').count() === 1, 'no word spacing by default');
    await page.click('[data-testid=card-spacing]');
    await page.waitForSelector('[data-testid=sentence].spaced');
    await page.click('[data-testid=card-spacing]');
    await page.waitForSelector('[data-testid=sentence].unspaced');
    ok('word-spacing chip toggles gaps between words');
    await page.click('[data-testid=card-pinyin]');
    await page.waitForSelector('[data-testid=sentence] .py');
    const tokCount = await page.locator('[data-testid=sentence] .tok').count();
    const hzCount = await page.locator('[data-testid=sentence] .tok .hz').count();
    const pyCount = await page.locator('[data-testid=sentence] .tok .py').count();
    assert.ok(tokCount >= 1 && hzCount === pyCount && pyCount >= tokCount, `tokens ${tokCount}, hz ${hzCount}, py ${pyCount}`);
    assert.equal(await page.locator('[data-testid=sentence] ruby').count(), 0, 'grid layout, not <ruby>');
    await page.click('[data-testid=card-translation]');
    await page.waitForSelector('[data-testid=translation]');
    const enText = (await page.textContent('[data-testid=translation]')).trim();
    assert.match(enText, /[A-Za-z]{2,}/, `sentence translation shown: ${enText}`);
    assert.doesNotMatch(enText, /machine translation/);
    ok(`translation chip shows: ${enText.slice(0, 50)}`);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const copied = await page.evaluate(async () => {
      const el = document.querySelector('[data-testid=sentence]');
      const range = document.createRange(); range.selectNodeContents(el);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      document.execCommand('copy');
      return navigator.clipboard.readText();
    });
    const expectedText = await page.evaluate(() => [...document.querySelectorAll('[data-testid=sentence] .hz')].map((e) => e.textContent).join(''));
    assert.equal(copied, expectedText, 'copy yields only the characters, no pinyin');
    assert.match(copied, /^\p{Script=Han}+$/u);
    ok(`copied selection is hanzi only: ${copied}`);
    const hzToneClasses = await page.locator('[data-testid=sentence] .hz[class*=" t"]').count();
    assert.ok(hzToneClasses >= 1, 'characters carry tone classes');
    await page.click('[data-testid=card-pinyin]'); // chip on the card itself: off again
    await page.waitForSelector('[data-testid=sentence].no-pinyin');
    assert.equal(await page.getAttribute('[data-testid=card-pinyin]', 'aria-checked'), 'false');
    assert.equal(await page.locator('[data-testid=sentence] .py').count(), 0, 'pinyin hidden');
    assert.equal(await page.locator('[data-testid=sentence] .hz[class*=" t"]').count(), 0, 'tone colours hidden with pinyin');
    await page.click('[data-testid=menu]');
    await page.click('[data-testid=menu-pinyin]');
    await page.waitForSelector('[data-testid=sentence]:not(.no-pinyin) .py');
    ok('pinyin chip toggles pinyin and tone colours; the menu item does the same');
    const pyBelow = await page.evaluate(() => {
      const t = document.querySelector('[data-testid=sentence] .tok');
      return t.querySelector('.py').getBoundingClientRect().top >= t.querySelector('.hz').getBoundingClientRect().bottom - 2;
    });
    assert.ok(pyBelow, 'pinyin row sits under the hanzi row');
    ok(`${tokCount} tokens with per-character pinyin (${pyCount} syllables)`);
    await noHorizontalScroll(page, 'sentence back');
    await page.locator('[data-testid=sentence] .tok').first().click();
    await page.waitForSelector('[data-testid=popover]');
    const pop = await page.textContent('[data-testid=popover]');
    ok(`popover: "${pop.replace(/\s+/g, ' ').trim().slice(0, 60)}"`);
    assert.equal(await page.locator('[data-testid=popover] button[aria-label=Close]').count(), 0, 'no ✕ button');
    await page.click('[data-testid=transport]', { position: { x: 2, y: 2 } }); // tap somewhere else on the card
    await page.waitForSelector('[data-testid=popover]', { state: 'detached' });
    ok('tapping outside the popover closes it');
    // Pulse ring clearance: the transport row starts below the ring's largest extent.
    const clear = await page.evaluate(() => {
      const b = document.querySelector('[data-testid=replay]').getBoundingClientRect();
      const t = document.querySelector('[data-testid=transport]').getBoundingClientRect();
      const ringOut = ((b.height + 12) / 2) * 1.25 - b.height / 2; // inset −6px, scale 1.25
      return { gap: t.top - b.bottom, ringOut };
    });
    assert.ok(clear.gap >= clear.ringOut, `transport gap ${clear.gap}px ≥ pulse overshoot ${clear.ringOut}px`);
    ok(`pulse ring clears the buttons below (${Math.round(clear.gap)}px ≥ ${Math.round(clear.ringOut)}px)`);
    await page.click('[data-testid=grade-good]');

    step('6b. Vocab list: "No audio" filter lists words that have a reading but no clip');
    await page.goto(url + '#/import');
    await page.fill('[data-testid=import-text]', '上市公司\n学习');
    await page.click('[data-testid=import-preview-btn]');
    await page.waitForSelector('[data-testid=import-confirm]');
    await page.click('[data-testid=import-confirm]');
    await toastText(page);
    await page.goto(url + '#/vocab');
    await page.waitForSelector('[data-testid=vocab-row]');
    await page.click('[data-testid=filter-noaudio]');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=vocab-row] .hz')].some((e) => e.textContent === '上市公司'));
    const noAudioRows = await page.$$eval('[data-testid=vocab-row]', (els) => els.map((e) => ({ hz: e.querySelector('.hz').textContent, has: e.querySelector('.audio-flag').classList.contains('has'), py: e.querySelector('.pinyin')?.textContent || '' })));
    assert.ok(noAudioRows.length >= 1 && noAudioRows.every((r) => !r.has), 'only rows without audio');
    assert.ok(!noAudioRows.some((r) => r.hz === '学习'), '学习 (has audio) is filtered out');
    assert.ok(noAudioRows.find((r) => r.hz === '上市公司').py.length > 0, 'no-audio row still shows a reading');
    ok(`No audio filter: ${noAudioRows.length} rows, all without a clip, readings present`);

    step('7. Export backup');
    await page.goto(url + '#/settings');
    await page.waitForSelector('[data-testid=about-sources] li');
    assert.ok((await page.locator('[data-testid=about-sources] li').count()) >= 2, 'About lists manifest sources');
    ok('About lists sources with licences');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=export-backup]')]);
    assert.match(download.suggestedFilename(), /^clf-backup-\d{8}\.json$/);
    const backupPath = await download.path();
    const backup = JSON.parse(readFileSync(backupPath, 'utf8'));
    const expected = new Set([...words.filter(inHsk12).map((w) => w.s), '学习', '朋友', '图书馆', '上市公司']).size; // 上市公司 was imported in step 6b
    assert.equal(backup.vocab.length, expected, `vocab length ${backup.vocab.length} = HSK1+2 ∪ imports (${expected})`);
    assert.ok(backup.vocab.length >= Math.min(150, expected));
    assert.ok(backup.reviews.length >= 2 && backup.cards.length >= 2);
    ok(`${download.suggestedFilename()}: ${backup.vocab.length} vocab, ${backup.cards.length} cards, ${backup.reviews.length} reviews`);

    step('8. Delete all → restore backup');
    await page.click('[data-testid=delete-all]');
    await page.waitForSelector('[data-testid=empty-state]');
    ok('delete all → empty state');
    await page.goto(url + '#/settings');
    await page.setInputFiles('[data-testid=restore-file]', backupPath);
    await page.waitForSelector('[data-testid=tile-words]');
    const restored = await page.evaluate(() => window.__clf.debug());
    assert.equal(restored.vocab, backup.vocab.length);
    assert.equal(restored.reviews, backup.reviews.length);
    ok(`restored ${restored.vocab} vocab, ${restored.reviews} reviews`);

    step('9. Service worker + clip cache');
    const swOk = await page.evaluate(() => Promise.race([
      navigator.serviceWorker.ready.then(() => true),
      new Promise((r) => setTimeout(() => r(false), 5000)),
    ]));
    assert.ok(swOk, 'service worker became ready');
    const cached = await page.evaluate(async () => (await (await caches.open('clips-v1')).keys()).length);
    assert.ok(cached >= 1, `clips-v1 has ${cached} entries`);
    ok(`service worker ready; clips-v1 holds ${cached} clips`);

    step('10. Autoplay blocked → button stays a plain Play (NotAllowedError fallback)');
    const ctx2 = await browser.newContext({ viewport: VIEWPORT, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    await ctx2.addInitScript(() => {
      HTMLMediaElement.prototype.play = function play() { return Promise.reject(new DOMException('blocked', 'NotAllowedError')); };
    });
    const p2 = await ctx2.newPage();
    p2.on('pageerror', (e) => errors.push(e.message));
    await p2.goto(url + '#/import');
    await p2.check('[data-testid=hsk-1]');
    await p2.click('[data-testid=hsk-add]');
    await toastText(p2);
    await p2.goto(url + '#/study/listen');
    await p2.waitForSelector('[data-testid=replay].blocked');
    assert.doesNotMatch(await p2.textContent('[data-testid=replay]'), /Tap to play|Paused|failed/);
    assert.equal(await p2.getAttribute('[data-testid=replay]', 'aria-label'), 'Play audio');
    ok('blocked autoplay leaves a plain Play button with no hint text');
    await ctx2.close();

    step('11. Carried-over progress: reviews first, text cards, then new words');
    const ctx3 = await browser.newContext({ viewport: VIEWPORT, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    const day = 86400e3;
    const progress = { exportedAt: new Date().toISOString(), words: [
      { s: '学习', t: '學習', interval: 10, due: Date.now() - 2 * day },
      { s: '上市公司', interval: 5, due: Date.now() - day }, // no recording
      { s: '朋友', interval: 50, due: Date.now() + 20 * day },
      { s: '喜欢', known: 1 },
    ] };
    await ctx3.route('**/data/user/progress.json*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(progress) }));
    const p3 = await ctx3.newPage();
    p3.on('pageerror', (e) => errors.push(e.message));
    await p3.goto(url + '#/');
    assert.match(await toastText(p3), /3 words carried over from Hack Chinese/);
    assert.equal((await p3.textContent('[data-testid=due-words]')).trim(), '2');
    ok('2 due, 0 new; 1 not yet due, 1 known');
    const canIntroduce = !!hsk;
    if (canIntroduce) assert.match(await p3.textContent('[data-testid=tile-words] .counts'), /^2 due, then 8 new \(HSK \d.*\)$/);
    await p3.click('[data-testid=start-words]');
    const answer = async (g) => {
      const n = await p3.textContent('[data-testid=session-count]');
      await p3.click('[data-testid=reveal]');
      await p3.click(`[data-testid=grade-${g}]`);
      await p3.waitForFunction((prev) => document.querySelector('[data-testid=session-count]').textContent !== prev, n);
    };
    await p3.waitForSelector('[data-testid=word-front]');
    await answer('good');
    await p3.waitForSelector('[data-testid=reveal]');
    assert.equal((await p3.textContent('[data-testid=word-front]')).trim(), '上市公司');
    await p3.click('[data-testid=reveal]');
    assert.equal(await p3.locator('[data-testid=replay]').count(), 0, 'no audio controls without a recording');
    ok('a word without a recording works the same, minus the audio');
    await p3.click('[data-testid=grade-good]');
    await p3.waitForSelector('[data-testid=summary]');
    if (canIntroduce) {
      assert.equal(await p3.textContent('[data-testid=study-more]'), 'Study more');
      await p3.click('[data-testid=study-more]');
      await p3.waitForSelector('[data-testid=new-word]');
      assert.match(await p3.textContent('[data-testid=session-count]'), /^0\/8$/, 'the daily limit of 8 applies');
      const before = (await p3.evaluate(() => window.__clf.debug())).vocab;
      await answer('easy');
      assert.equal((await p3.evaluate(() => window.__clf.debug())).vocab, before + 1, 'a studied new word joins the vocab');
      await p3.click('[data-testid=undo]');
      await p3.waitForSelector('[data-testid=answer-hanzi]');
      assert.equal((await p3.evaluate(() => window.__clf.debug())).vocab, before, 'undo takes it out again');
      await p3.click('[data-testid=grade-easy]');
      await p3.goto(url + '#/');
      await p3.waitForSelector('[data-testid=tile-words]');
      assert.equal((await p3.textContent('[data-testid=new-words]')).trim(), '7');
      ok('then 8 new words; grading one adds it to the vocab, undo removes it');
    }
    await p3.reload();
    await p3.waitForSelector('[data-testid=tile-words]');
    assert.equal((await p3.textContent('[data-testid=due-words]')).trim(), '0', 'the import runs once and does not reset progress');
    ok('reopening does not import again');
    await ctx3.close();

    step('11a. Reading a word: report bad audio');
    const once = (w) => words.filter((x) => x.s === w.s).length === 1;
    const several = words.find((w) => w.clips.length >= 2 && once(w));
    const single = words.find((w) => w.clips.length === 1 && once(w));
    assert.ok(several && single, 'the data has a word with several recordings and one with a single recording');
    const ctx6 = await browser.newContext({ viewport: { width: 375, height: 640 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    const carried = { exportedAt: new Date().toISOString(), words: [
      { s: several.s, interval: 10, due: Date.now() - 2 * day },
      { s: single.s, interval: 10, due: Date.now() - day },
    ] };
    await ctx6.route('**/data/user/progress.json*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(carried) }));
    await ctx6.addInitScript(() => { // which file each play() starts
      window.__played = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { if (!this.src.startsWith('data:')) window.__played.push(this.src); return play.call(this); };
    });
    const p6 = await ctx6.newPage();
    p6.on('pageerror', (e) => errors.push(e.message));
    await p6.goto(url + '#/');
    await toastText(p6);
    await p6.click('[data-testid=start-words]');
    await p6.waitForSelector('[data-testid=word-front]');
    assert.equal((await p6.textContent('[data-testid=word-front]')).trim(), several.s);
    const played = () => p6.evaluate(() => window.__played);
    const suspended = () => p6.evaluate(() => [...window.__clf.app.state.suspendedClips]);
    const report = async () => { await p6.waitForTimeout(750); await p6.click('[data-testid=report-audio]'); };
    const fits = () => p6.evaluate(() => (document.getElementById('app').scrollHeight <= document.getElementById('app').clientHeight));
    assert.equal(await p6.locator('[data-testid=report-audio]').count(), 0, 'no button before the pinyin');
    await p6.click('[data-testid=menu]');
    assert.ok(await p6.isVisible('[data-testid=menu-skip]') && !await p6.isVisible('[data-testid=menu-bad-audio]'), 'nor a menu entry: nothing was heard yet');
    await p6.click('[data-testid=menu]');
    await p6.click('[data-testid=reveal]');
    await p6.waitForSelector('[data-testid=report-audio]');
    assert.ok((await p6.locator('[data-testid=report-audio]').boundingBox()).height >= 36, 'big enough to tap');
    assert.ok(await fits(), 'no scrolling with the answer on a small phone');
    await p6.click('[data-testid=menu]');
    assert.ok(await p6.isVisible('[data-testid=menu-bad-audio]'), 'the menu entry is back');
    await p6.click('[data-testid=menu]');
    for (let n = 1; n < several.clips.length; n++) {
      const before = await played();
      assert.equal(before.length, n, 'one play per voice');
      await report();
      assert.match(await p6.textContent('#toast'), /Trying another voice/);
      const after = await played();
      assert.equal(after.length, n + 1, 'the next voice plays at once');
      assert.ok(!before.includes(after[n]), 'and it is not one already reported');
      assert.equal((await suspended()).length, n);
      assert.equal(await p6.locator('[data-testid=grade-good]').count(), 1, 'same card, still showing the answer');
    }
    await p6.click('[data-testid=report-audio]');
    assert.equal((await suspended()).length, several.clips.length - 1, 'a double tap reports one voice');
    await report();
    assert.match(await p6.textContent('#toast'), /no other recording/);
    assert.equal(await p6.locator('[data-testid=replay], [data-testid=transport], [data-testid=report-audio]').count(), 0, 'no voice left: no audio controls');
    assert.equal((await p6.textContent('[data-testid=answer-hanzi]')).trim(), several.s, 'the card stays');
    assert.equal((await played()).length, several.clips.length, 'nothing more is played');
    ok(`${several.s}: each report plays the next of ${several.clips.length} voices, then the audio goes away`);
    await p6.click('[data-testid=grade-good]');
    await p6.waitForFunction((s) => document.querySelector('[data-testid=word-front]')?.textContent.trim() === s, single.s);
    await p6.click('[data-testid=reveal]');
    assert.ok(await fits(), 'no scrolling on the back on a small phone');
    await report();
    assert.match(await p6.textContent('#toast'), /no other recording/);
    assert.equal(await p6.locator('[data-testid=replay], [data-testid=transport], [data-testid=report-audio]').count(), 0);
    assert.ok(await p6.isVisible('[data-testid=grade-good]') && await p6.isVisible('[data-testid=meaning]'), 'the back stays, ready to grade');
    const logged = await p6.evaluate(() => window.__clf.debug());
    assert.equal(logged.reviews, several.clips.length + 2, 'every report is logged');
    ok(`${single.s}: reporting the only recording on the back removes the audio`);
    // Settings hands the reports over as text: they are stored in this browser only.
    await p6.evaluate(() => {
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied = t; } }, configurable: true });
    });
    await p6.goto(url + '#/settings');
    await p6.click('[data-testid=send-reports]');
    const reportList = await p6.evaluate(() => window.__copied);
    for (const id of await suspended()) assert.ok(reportList.includes(`(${id})`), `${id} is in the list to send`);
    assert.ok(reportList.includes(several.s) && reportList.includes(single.s), 'with the words themselves');
    ok('Settings: the list of reported clips can be sent or copied');
    await ctx6.close();

    step('11b. Update detection: changed ETag on foreground → reload offered / performed');
    const ctx5 = await browser.newContext({ viewport: VIEWPORT, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    let etag = '"v1"';
    await ctx5.route('**/index.html', (r) => (r.request().method() === 'HEAD' ? r.fulfill({ status: 200, headers: { etag, 'last-modified': 'Fri, 25 Sep 2026 10:00:00 GMT' } }) : r.continue()));
    const p5 = await ctx5.newPage();
    p5.on('pageerror', (e) => errors.push(e.message));
    await p5.goto(url + '#/settings');
    await p5.waitForFunction(() => window.__clf?.app?.siteVersion?.());
    assert.ok(await p5.isVisible('[data-testid=reload-app]'), 'Reload app button');
    await p5.click('[data-testid=check-update]');
    assert.match(await toastText(p5), /latest version/);
    etag = '"v2"';
    await p5.goto(url + '#/study/sentences'); // mid-session: must not auto-reload
    await p5.waitForSelector('[data-testid=replay], [data-testid=summary]');
    const r5 = await p5.evaluate(() => window.__clf.app.checkForUpdate());
    assert.equal(r5.status, 'changed');
    assert.match(await p5.textContent('#toast'), /New version available/);
    assert.ok(await p5.isVisible('#toast .toast-action'), 'Reload action offered while studying');
    ok('changed site version → Reload offered mid-session (no forced reload)');
    await ctx5.close();

    step('11c. Home-screen app on iOS: pull to refresh');
    const ctx7 = await browser.newContext({ viewport: { width: 402, height: 780 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    await ctx7.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    let etag7 = '"v1"';
    await ctx7.route('**/index.html', (r) => (r.request().method() === 'HEAD' ? r.fulfill({ status: 200, headers: { etag: etag7 } }) : r.continue()));
    const p7 = await ctx7.newPage();
    p7.on('pageerror', (e) => errors.push(e.message));
    await p7.goto(url + '#/settings');
    await p7.waitForFunction(() => window.__clf?.app?.siteVersion?.());
    const cdp = await ctx7.newCDPSession(p7);
    const clearOfEdge = (sel) => p7.evaluate((q) => {
      const edge = document.querySelector('.top-edge').getBoundingClientRect(); const b = document.querySelector(q).getBoundingClientRect();
      return edge.height >= 12 && b.top >= edge.bottom;
    }, sel);
    assert.ok(await clearOfEdge('#nav-back'), 'the solid strip at the top does not cover the top bar buttons');
    const pull = async (dy) => {
      const at = (y) => [{ x: 200, y }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(200) });
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(200 + (dy * i) / 8) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const mark = () => p7.evaluate(() => { window.__same = true; });
    await mark();
    await pull(80);
    await p7.waitForTimeout(400);
    assert.ok(await p7.evaluate(() => window.__same), 'a short pull does nothing');
    await p7.evaluate(() => document.getElementById('app').scrollTo(0, 300));
    await pull(250);
    await p7.waitForTimeout(400);
    assert.ok(await p7.evaluate(() => window.__same), 'pulling while scrolled down only scrolls');
    await p7.evaluate(() => document.getElementById('app').scrollTo(0, 0));
    await pull(250);
    await p7.waitForFunction(() => !window.__same && window.__clf?.app);
    assert.match(await toastText(p7), /latest version/);
    ok('a full pull at the top reloads the app and says it is up to date');
    await p7.goto(url + '#/study/words');
    await p7.waitForSelector('[data-testid=study]');
    assert.ok(await clearOfEdge('[data-testid=study-back]'), 'nor the back button while studying');
    await mark();
    await pull(250);
    assert.match(await toastText(p7), /latest version/);
    await p7.waitForTimeout(400);
    etag7 = '"v2"';
    await pull(250);
    await p7.waitForSelector('#toast .toast-action');
    assert.ok(await p7.evaluate(() => window.__same), 'a session is never reloaded without asking');
    ok('while studying, a pull checks for a new version and offers the reload');
    await ctx7.close();

    step('11d. Every control on every screen can be reached, whatever height the page is told');
    for (const [label, viewport, screen, visible] of [
      ['iPhone, page reported 160px too tall', { width: 402, height: 980 }, { width: 402, height: 874 }, 820],
      ['small phone', { width: 375, height: 647 }, { width: 375, height: 667 }, 647],
    ]) {
      const ctx8 = await browser.newContext({ viewport, screen, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
      await ctx8.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
      const known = { exportedAt: new Date().toISOString(), words: words.filter((w) => w.hsk === 1).slice(0, 40).map((w) => ({ s: w.s, interval: 10, due: Date.now() - day })) };
      await ctx8.route('**/data/user/progress.json*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(known) }));
      const p8 = await ctx8.newPage();
      p8.on('pageerror', (e) => errors.push(e.message));
      const reachable = async (where) => {
        const r = await p8.evaluate((h) => {
          const bad = []; let n = 0;
          for (const el of document.querySelectorAll('button, a[href], select, textarea, input:not([type=file])')) {
            if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !el.getClientRects().length) continue;
            el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            const b = el.getBoundingClientRect(); n++;
            if (b.top < -1 || (b.bottom > h + 1 && b.height < h) || b.left < 0 || b.right > innerWidth + 1) bad.push(`${el.dataset.testid || el.textContent.trim().slice(0, 20)} ${Math.round(b.top)}–${Math.round(b.bottom)}`);
          }
          const main = document.getElementById('app'); main.scrollTop = 1e6;
          const end = main.lastElementChild.getBoundingClientRect().bottom;
          if (end > h + 1) bad.push(`end of the page ${Math.round(end)}`);
          main.scrollTop = 0;
          return { n, bad, page: document.scrollingElement.scrollTop };
        }, visible);
        assert.deepEqual([r.bad, r.page], [[], 0], `${label}, ${where}: out of reach`);
        return r.n;
      };
      let controls = 0;
      for (const hash of ['', 'import', 'vocab', 'settings', 'activity']) {
        await p8.goto(`${url}#/${hash}`);
        await p8.waitForSelector('main > .screen');
        controls += await reachable(hash || 'home');
      }
      for (const mode of ['words', 'listen', 'sentences']) {
        await p8.goto(`${url}#/study/${mode}`);
        await p8.waitForSelector('.actions .btn');
        controls += await reachable(`${mode} front`);
        if (mode === 'sentences' && !await p8.locator('[data-testid=reveal]').count()) continue;
        await p8.click('[data-testid=reveal]');
        controls += await reachable(`${mode} back`);
        await p8.evaluate(() => window.__clf.app.toast('Test'));
        const box = await p8.locator('#toast').boundingBox();
        assert.ok(box.y + box.height <= visible, 'messages stay visible');
        await p8.click('[data-testid=grade-good]');
        await p8.waitForSelector('[data-testid^=reveal]');
        await p8.click('[data-testid=study-back]');
        await p8.waitForSelector('[data-testid=summary]');
        controls += await reachable(`${mode} summary`);
        await p8.click('[data-testid=study-home]');
        await p8.waitForSelector('.tile');
      }
      ok(`${label}: ${controls} controls checked, all within the visible ${visible}px`);
      await ctx8.close();
    }

    step('12. No progress file in the site → silent');
    const ctx4 = await browser.newContext({ viewport: VIEWPORT, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    await ctx4.route('**/data/user/*', (r) => r.fulfill({ status: 404, body: 'not found' }));
    const p4 = await ctx4.newPage();
    p4.on('pageerror', (e) => errors.push(e.message));
    await p4.goto(url + '#/');
    await p4.waitForSelector('[data-testid=empty-state]');
    await p4.waitForTimeout(500);
    assert.equal(await p4.isVisible('#toast'), false, 'nothing announced');
    ok('no progress file → nothing shown, no errors');
    await ctx4.close();

    assert.deepEqual(errors, [], 'no uncaught page errors');
    ok('no uncaught page errors');
    console.log(`\ne2e smoke: all ${checks} checks passed`);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('\n✗ e2e smoke FAILED:', err);
  process.exit(1);
});

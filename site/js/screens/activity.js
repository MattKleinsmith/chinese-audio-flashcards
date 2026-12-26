// activity.js — "Activity" screen: what you did today and recently, then what is stored in this
// browser and whether it is intact. Reached from the ≡ menu and Settings. Read-only; meant for peace of mind and
// debugging ("is my progress still here after reinstalling / switching browsers?").
//
// Sections:
//   1. Activity      — today per mode, reviews per day for the last 14 days, the last 40 reviews
//   2. Your ear       — words tested by ear, the sounds missed most, words waiting for their date
//   3. Storage       — where the app runs (home-screen app or browser tab), IndexedDB mode,
//                      persisted-storage grant, bytes used / quota, cached audio clips
//   4. What's inside — vocab by source, cards by status, review log size, first/last review,
//                      progress import record, app build, data bundle date

import { h, clear, plural } from '../util.js';
import { getMeta } from '../db.js';
import { CLIP_CACHE } from '../audio.js';
import { MODES } from './home.js';
import { hardSounds } from '../ear.js';

const CARD_PREFIX = { listen: 'listen:', sentences: 'sentence:' };

const fmtBytes = (n) => (n == null ? '?' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const fmtTime = (ts) => (ts ? new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never');
const dayKey = (ts, dayStart) => { const d = new Date(ts - dayStart * 3600e3); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Pure: summarise the review log. Unit-tested. */
export function summariseReviews(reviews, { dayStart = 4, days = 14, now = Date.now() } = {}) {
  const graded = reviews.filter((r) => r && r.ts && ['again', 'hard', 'good', 'easy'].includes(r.grade));
  const byDay = new Map();
  for (let i = 0; i < days; i++) byDay.set(dayKey(now - i * 86400e3, dayStart), { reviews: 0, again: 0, cards: new Set() });
  for (const r of graded) {
    const k = dayKey(r.ts, dayStart);
    const d = byDay.get(k);
    if (!d) continue;
    d.reviews++; if (r.grade === 'again') d.again++; d.cards.add(r.cardId);
  }
  const daysOut = [...byDay.entries()].map(([day, d]) => ({ day, reviews: d.reviews, again: d.again, cards: d.cards.size }));
  const ts = graded.map((r) => r.ts);
  return {
    total: graded.length,
    first: ts.length ? Math.min(...ts) : null,
    last: ts.length ? Math.max(...ts) : null,
    today: daysOut[0],
    days: daysOut,
    recent: [...graded].sort((a, b) => b.ts - a.ts).slice(0, 40),
  };
}

function row(label, value, testid) {
  return h('div', { class: 'kv', 'data-testid': testid }, h('span', { class: 'muted' }, label), h('strong', {}, value));
}

/** What the review log says about this listener's ear (words known by sight only). */
function earSection(state) {
  state.refitEar();
  const { model, samples } = state.ear;
  const { listen } = state.stats();
  const missed = samples.filter((s) => s.y >= 0.5).length;
  const sounds = hardSounds(model, samples);
  const name = (s) => (s.startsWith('-') ? `…${s.slice(1)}` : s.endsWith('-') ? `${s.slice(0, -1)}…` : s);
  return h('section', { class: 'card', 'data-testid': 'ear' }, h('h2', {}, 'Your ear'),
    row('Known words tested', `${samples.length} · ${missed} missed`, 'ear-tested'),
    row('Waiting for their date', plural(listen.later, 'word'), 'ear-later'),
    h('h3', {}, 'Sounds you miss most'),
    sounds.length
      ? h('ul', { class: 'log', 'data-testid': 'ear-sounds' }, sounds.map((s) => h('li', {}, h('strong', {}, name(s.sound)), h('span', { class: 'muted small' }, ` · missed ${s.missed} of ${plural(s.tried, 'word')}`))))
      : h('p', { class: 'muted small' }, 'Nothing stands out yet. This learns from the words you grade Again and the ones you play again.'),
    h('p', { class: 'muted small' }, 'Words you know by sight and are likely to mishear come first. The others wait for the date they had by sight.'));
}

export function render(root, app) {
  const { state, data, db } = app;
  const screen = h('div', { class: 'screen activity', 'data-testid': 'activity' }, h('h1', {}, 'Activity'));
  root.append(screen);
  const storage = h('section', { class: 'card' }, h('h2', {}, 'Storage'), h('p', { class: 'muted small' }, 'Loading…'));
  const inside = h('section', { class: 'card' }, h('h2', {}, 'What is stored here'));
  const activity = h('section', { class: 'card' }, h('h2', {}, 'Reviews'));
  screen.append(activity, earSection(state), storage, inside);

  // ---- 2. Storage --------------------------------------------------------------------------
  (async () => {
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    let estimate = null; let persisted = null; let clipCount = null; let clipBytes = null;
    try { estimate = await navigator.storage?.estimate?.(); } catch { /* ignore */ }
    try { persisted = await navigator.storage?.persisted?.(); } catch { /* ignore */ }
    try {
      if (typeof caches !== 'undefined') {
        const cache = await caches.open(CLIP_CACHE);
        const keys = await cache.keys();
        clipCount = keys.length;
        // Size a sample to keep this cheap; extrapolate for the rest.
        let sampled = 0; let bytes = 0;
        for (const k of keys.slice(0, 25)) { const r = await cache.match(k); if (r) { bytes += (await r.arrayBuffer()).byteLength; sampled++; } }
        clipBytes = sampled ? Math.round((bytes / sampled) * keys.length) : 0;
      }
    } catch { /* ignore */ }
    clear(storage);
    storage.append(h('h2', {}, 'Storage'),
      row('Running as', standalone ? 'Home-screen app' : 'Browser tab', 'ls-mode'),
      row('Database', db.mode === 'memory' ? 'In-memory only (nothing is saved!)' : 'IndexedDB (saved on this device)', 'ls-db'),
      row('Persistent storage', persisted === null ? 'unknown' : persisted ? 'granted' : 'not granted (browser may evict under pressure)', 'ls-persist'),
      row('Site data used', estimate ? `${fmtBytes(estimate.usage)} of ${fmtBytes(estimate.quota)}` : 'unknown', 'ls-usage'),
      row('Cached audio clips', clipCount === null ? 'unknown' : `${clipCount} (≈ ${fmtBytes(clipBytes)})`, 'ls-clips'),
      row('Browser', navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 80), 'ls-ua'),
      h('p', { class: 'muted small' }, 'On a fresh phone this page shows 0 words and no reviews. If your counts are here after reinstalling or reopening, your progress survived.'));
  })();

  // ---- 3. What's inside -------------------------------------------------------------------
  (async () => {
    const vocab = [...state.vocab.values()];
    const bySource = {};
    for (const v of vocab) bySource[v.source || 'unknown'] = (bySource[v.source || 'unknown'] || 0) + 1;
    const cards = [...state.cards.values()];
    const byStatus = { new: 0, learning: 0, review: 0 };
    for (const c of cards) byStatus[c.state?.status || 'new'] = (byStatus[c.state?.status || 'new'] || 0) + 1;
    const reviews = (await db.getAll('reviews').catch(() => [])) || [];
    const sum = summariseReviews(reviews, { dayStart: state.settings.dayStart });
    const imported = await getMeta(db, 'progressImported').catch(() => null);
    const dbCounts = { vocab: await db.count('vocab').catch(() => -1), cards: await db.count('cards').catch(() => -1), reviews: await db.count('reviews').catch(() => -1) };
    const srcLabel = { import: 'imported files', hackchinese: 'from Hack Chinese', hsk: 'HSK quick start', new: 'learned here' };
    inside.append(
      row('Vocab words', `${vocab.length}` + (Object.keys(bySource).length ? ` (${Object.entries(bySource).map(([k, n]) => `${n} ${srcLabel[k] || k}`).join(', ')})` : ''), 'ls-vocab'),
      row('Cards seen', `${cards.length} (${byStatus.new} new · ${byStatus.learning} learning · ${byStatus.review} review)`, 'ls-cards'),
      row('Reviews logged', `${sum.total}`, 'ls-reviews'),
      row('First review', fmtTime(sum.first), 'ls-first'),
      row('Last review', fmtTime(sum.last), 'ls-last'),
      row('Rows in database', `vocab ${dbCounts.vocab} · cards ${dbCounts.cards} · reviews ${dbCounts.reviews}`, 'ls-rows'),
      row('Hack Chinese progress', imported ? `${imported.cards} words carried over · ${fmtTime(imported.at)}` : 'none', 'ls-hc'),
      row('Audio bundle', `${data.words.length} words · ${data.sentences.length} sentences · built ${data.manifest.builtAt || '?'}`, 'ls-bundle'),
      row('App build', app.buildSha || 'dev', 'ls-build'),
      row('Site version', (() => { const v = app.siteVersion?.(); return v ? (v.modified ? new Date(v.modified).toLocaleString() : v.etag) : 'unknown'; })(), 'ls-site'));

    // ---- 1. Activity ----------------------------------------------------------------------
    const todayText = (t) => (t.reviews ? `${plural(t.reviews, 'review')} · ${plural(t.cards, 'card')} · ${t.again} again` : 'none');
    activity.append(h('h3', {}, 'Today'), ...MODES.map((m) => {
      const mine = reviews.filter((r) => r?.cardId?.startsWith?.(CARD_PREFIX[m.id]));
      return row(m.label, todayText(summariseReviews(mine, { dayStart: state.settings.dayStart, days: 1 }).today), `today-${m.id}`);
    }), row('Total', todayText(sum.today), 'ls-today'));
    const table = h('table', { class: 'plain', 'data-testid': 'ls-days' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', {}, 'Reviews'), h('th', {}, 'Cards'), h('th', {}, 'Again'))),
      h('tbody', {}, sum.days.map((d) => h('tr', { class: d.reviews ? '' : 'muted' }, h('td', {}, d.day), h('td', {}, String(d.reviews)), h('td', {}, String(d.cards)), h('td', {}, String(d.again))))));
    activity.append(h('h3', {}, 'Last 14 days'), table);
    const label = (cardId) => {
      const [kind, id] = cardId.split(/:(.*)/);
      if (kind === 'word' || kind === 'listen') return data.wordById(id)?.s || id;
      if (kind === 'sentence') return data.sentencesById.get(id)?.text || id;
      return cardId;
    };
    activity.append(h('h3', {}, `Recent reviews (${Math.min(40, sum.recent.length)})`),
      sum.recent.length
        ? h('ul', { class: 'log', 'data-testid': 'ls-log' }, sum.recent.map((r) => h('li', {},
          h('span', { class: 'muted small' }, fmtTime(r.ts)), ' ',
          h('span', { class: `grade-${r.grade}` }, r.grade), ' ',
          h('span', { lang: 'zh-Hans' }, label(r.cardId)),
          r.elapsedMs ? h('span', { class: 'muted small' }, ` · ${(r.elapsedMs / 1000).toFixed(0)}s`) : null,
          r.hints ? h('span', { class: 'muted small' }, ` · ${r.hints} hint${r.hints === 1 ? '' : 's'}${r.hintChars ? ` (${r.hintChars} char)` : ''}`) : null)))
        : h('p', { class: 'muted' }, 'No reviews yet.'));
  })();
}

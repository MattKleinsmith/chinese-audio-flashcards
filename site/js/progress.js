// progress.js — one-time import of the word progress carried over from Hack Chinese.
//
// data/user/progress.json is the final state of that account (the subscription has ended, so it
// never changes): { exportedAt, words: [{ s, t?, interval, due } | { s, known } | { s, blocked }] }.
// On the first open after this shipped, every word gets a review card with its old interval and
// due date, so reviews carry on where they stopped. Words marked known there are never
// scheduled; blocked ones become suspended cards. Pure part (planProgress) is unit-tested.

import { getMeta, setMeta } from './db.js';
import { newCardState, DAY } from './scheduler.js';

const META_KEY = 'progressImported';
const SOURCE = 'hackchinese'; // same label the old daily sync used, so existing rows match

/**
 * What to write for a progress file, given the current vocab and cards.
 * A card reviewed in this app more recently than in the import keeps its own schedule.
 * @returns {{ vocab: object[], cards: object[] }} rows to put (new or changed only)
 */
export function planProgress(progress, vocab, cards, wordId, now = Date.now()) {
  const out = { vocab: [], cards: [] };
  (progress.words || []).forEach((w, i) => {
    if (!w || !w.s) return;
    const row = vocab.get(w.s);
    if (!row || (w.known && !row.known)) {
      out.vocab.push({ ...(row || { s: w.s, ...(w.t ? { t: w.t } : {}), addedAt: now + i, source: SOURCE }), ...(w.known ? { known: true } : {}) });
    }
    if (w.known) return;
    const ref = wordId(w.s, w.t);
    const cardId = `word:${ref}`;
    const old = cards.get(cardId);
    const base = { cardId, kind: 'word', ref, createdAt: now, ...(old || {}) };
    if (w.blocked) {
      if (!old) out.cards.push({ ...base, state: newCardState(now), suspended: true });
      return;
    }
    const lastReview = Math.round(w.due - w.interval * DAY);
    if (old && old.state && old.state.status !== 'new' && (old.state.lastReview || 0) >= lastReview) return;
    out.cards.push({ ...base, state: { ...newCardState(now), status: 'review', reps: 1, interval: Math.max(1, w.interval), due: w.due, lastReview } });
  });
  return out;
}

/** Import data/user/progress.json once per device. Resolves to the number of cards scheduled. Never throws. */
export async function importProgress(app, dataDir = './data/') {
  const { db, state, data } = app;
  try {
    if (await getMeta(db, META_KEY)) return 0;
    const res = await fetch(`${dataDir}user/progress.json`, { cache: 'no-cache' });
    if (!res.ok) return 0;
    const progress = await res.json();
    const plan = planProgress(progress, state.vocab, state.cards, (s, t) => data.wordId(s, t));
    await db.putMany('vocab', plan.vocab);
    await db.putMany('cards', plan.cards);
    for (const v of plan.vocab) state.vocab.set(v.s, v);
    for (const c of plan.cards) state.cards.set(c.cardId, c);
    await setMeta(db, META_KEY, { at: Date.now(), exportedAt: progress.exportedAt, cards: plan.cards.length });
    return plan.cards.length;
  } catch (err) {
    console.warn('progress import failed; will retry on the next open', err);
    return 0;
  }
}

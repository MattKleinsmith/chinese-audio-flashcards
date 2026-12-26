// state.js — the app's in-memory model, mirrored write-through to IndexedDB (db.js).
// Holds vocab, card rows, settings and suspended clips; screens read from here and call the
// async mutators, which update memory first and then persist (errors are logged, never
// thrown, so a flaky IndexedDB cannot break a study session).

import { loadSettings, getMeta, setMeta, DEFAULT_SETTINGS, STORES } from './db.js';
import { buildQueue, queueStats, unlockProgress, sightInterval } from './queue.js';
import { features, soundKey, fit, risk, attempts, replanHeard } from './ear.js';
import { newCardState } from './scheduler.js';

export const BACKUP_FORMAT = 'clf-backup';

async function safe(promise, what) {
  try { return await promise; } catch (err) { console.warn(`${what} failed`, err); return undefined; }
}

export class AppState {
  constructor(db, data) {
    this.db = db;
    this.data = data;
    this.vocab = new Map();
    this.cards = new Map();
    this.settings = { ...DEFAULT_SETTINGS };
    this.suspendedClips = new Set();
    this.reviews = []; // the log, for the ear model
    this.earSince = null; // see startEar()
    this.ear = null; // { model, samples, risk(wordId) }, see refitEar()
  }

  /** Load everything from the DB into memory. */
  async load() {
    const vocab = (await safe(this.db.getAll('vocab'), 'load vocab')) || [];
    vocab.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
    this.vocab = new Map(vocab.map((v) => [v.s, v]));
    const cards = (await safe(this.db.getAll('cards'), 'load cards')) || [];
    this.cards = new Map(cards.map((c) => [c.cardId, c]));
    this.settings = await loadSettings(this.db);
    this.suspendedClips = new Set((await getMeta(this.db, 'suspendedClips')) || []);
    this.reviews = (await safe(this.db.getAll('reviews'), 'load reviews')) || [];
    this.earSince = (await getMeta(this.db, 'earSince')) ?? null;
    this.refitEar();
    return this;
  }

  // ---- ear (ear.js): which words known by sight are likely to be misheard ---------------------

  /** Days between reviews of a word by sight; 0 if it is not known by sight. */
  sightInterval(ref) { return sightInterval(this.vocab.get(this.data.wordById(ref)?.s), this.cards.get(`word:${ref}`)); }

  /**
   * Once per device, after the progress import: words heard before first hearings took sight into
   * account get the later date they would have now, and first hearings start to follow the dates by sight.
   */
  async startEar(now = Date.now()) {
    if (this.earSince !== null) return;
    const moved = replanHeard([...this.cards.values()], this.reviews, (ref) => this.sightInterval(ref));
    for (const c of moved) this.cards.set(c.cardId, c);
    await safe(this.db.putMany('cards', moved), 'reschedule heard words');
    this.earSince = now;
    await safe(setMeta(this.db, 'earSince', now), 'save ear start');
    this.refitEar();
  }

  /** Learn from the log which sounds are missed. Runs whenever cards are queued, so it keeps up. */
  refitEar() {
    const common = new Map(); // how many words of the vocab and HSK 1–4 sound nearly the same
    const pool = new Set(this.vocab.keys());
    for (const [s, level] of this.data.hskLevels || []) if (level <= 4) pool.add(s);
    this.soundKeys ??= new Map();
    const keyOf = (w) => this.soundKeys.get(w.id) ?? this.soundKeys.set(w.id, soundKey(w.p)).get(w.id);
    for (const s of pool) { const w = this.data.lookup(s); if (w) common.set(keyOf(w), (common.get(keyOf(w)) || 0) + 1); }
    const cache = new Map();
    const featuresOf = (ref) => {
      if (cache.has(ref)) return cache.get(ref);
      const w = this.data.wordById(ref); const days = this.sightInterval(ref);
      const x = w && days ? features(w.p, days, Math.max(0, (common.get(keyOf(w)) || 1) - 1)) : null;
      cache.set(ref, x);
      return x;
    };
    const samples = attempts(this.reviews, featuresOf);
    const model = fit(samples);
    const risks = new Map();
    this.ear = { model, samples, risk: (ref) => {
      if (!risks.has(ref)) { const x = featuresOf(ref); risks.set(ref, x ? risk(model, x) : 1); }
      return risks.get(ref);
    } };
  }

  // ---- derived -------------------------------------------------------------------------------

  queueInput(mode, extra = {}) {
    return {
      mode,
      vocab: this.vocab,
      words: this.data.words,
      sentences: this.data.sentences,
      cards: this.cards,
      lookup: (s, t) => this.data.lookup(s, t),
      hskLevels: this.data.hskLevels,
      settings: this.settings,
      suspendedClips: this.suspendedClips,
      ear: this.ear && { risk: this.ear.risk, since: this.earSince ?? Date.now() },
      nowMs: Date.now(),
      ...extra,
    };
  }

  buildQueue(mode, extra) {
    if (mode === 'listen') this.refitEar();
    return buildQueue(this.queueInput(mode, extra));
  }
  stats() { return queueStats(this.queueInput('listen')); }

  /** Sentences unlocked now, out of all: { unlocked, total }. */
  unlockProgress() { return unlockProgress(this.queueInput('sentences')); }

  /** The same once this card is passed. */
  unlockProgressIfPassed(card) {
    const cards = new Map(this.cards).set(card.cardId, { ...card, state: { ...card.state, status: 'review' } });
    return unlockProgress(this.queueInput('sentences'), cards);
  }

  /** words.json entry for a vocab word, if any. */
  wordFor(s) { const v = this.vocab.get(s); return this.data.lookup(s, v && v.t); }

  /** Status label for a vocab word, by ear once it has been heard, else by sight: none | known | new | learning | review | suspended. */
  wordStatus(s) {
    if (this.vocab.get(s)?.known) return 'known';
    const w = this.wordFor(s);
    if (!w) return 'none';
    const heard = this.cards.get(`listen:${w.id}`);
    const card = heard && (heard.suspended || heard.state.status !== 'new') ? heard : this.cards.get(`word:${w.id}`);
    if (card && card.suspended) return 'suspended';
    return card ? card.state.status : 'new';
  }

  // ---- vocab ---------------------------------------------------------------------------------

  /**
   * Add entries (union, idempotent: existing words are left untouched).
   * @returns {{ added, withAudio }}
   */
  async addVocab(entries, source, listName) {
    const now = Date.now();
    const rows = [];
    let i = 0;
    for (const e of entries) {
      if (!e || !e.s || this.vocab.has(e.s)) continue;
      const row = { s: e.s, addedAt: now + i++, source };
      if (e.t) row.t = e.t;
      if (e.p) row.p = e.p;
      if (e.d) row.d = e.d;
      if (listName) row.listName = listName;
      rows.push(row);
      this.vocab.set(row.s, row);
    }
    if (rows.length) await safe(this.db.putMany('vocab', rows), 'save vocab');
    const withAudio = rows.filter((r) => this.data.hasAudio(r.s, r.t)).length;
    return { added: rows.length, withAudio };
  }

  async removeVocab(keys) {
    const list = [...keys];
    for (const k of list) this.vocab.delete(k);
    await safe(this.db.deleteMany('vocab', list), 'delete vocab');
    return list.length;
  }

  async removeVocabBySource(source) {
    return this.removeVocab([...this.vocab.values()].filter((v) => v.source === source).map((v) => v.s));
  }

  // ---- cards & reviews -----------------------------------------------------------------------

  /** Card rows are created lazily, the first time a card is shown. */
  async ensureCard(item) {
    let card = this.cards.get(item.cardId);
    if (!card) {
      card = { cardId: item.cardId, kind: item.kind, ref: item.ref, state: newCardState(Date.now()), createdAt: Date.now() };
      this.cards.set(card.cardId, card);
      await safe(this.db.put('cards', card), 'create card');
    }
    return card;
  }

  async saveCard(card) {
    this.cards.set(card.cardId, card);
    await safe(this.db.put('cards', card), 'save card');
  }

  /** Append to the review log; resolves to the row id (used by Undo) or undefined. */
  async logReview(entry) {
    const id = await safe(this.db.add('reviews', { ...entry }), 'log review');
    this.reviews.push({ ...entry, id });
    return id;
  }

  /** Remove one review-log row (Undo). */
  async deleteReview(id) {
    if (id === undefined || id === null) return;
    this.reviews = this.reviews.filter((r) => r.id !== id);
    await safe(this.db.delete('reviews', id), 'delete review');
  }

  async suspendClip(key) {
    this.suspendedClips.add(key);
    await setMeta(this.db, 'suspendedClips', [...this.suspendedClips]);
  }

  // ---- settings ------------------------------------------------------------------------------

  async setSetting(key, value) {
    this.settings[key] = value;
    await safe(this.db.put('settings', { key, value }), 'save setting');
  }

  // ---- backup / reset ------------------------------------------------------------------------

  async exportAll() {
    const dump = { format: BACKUP_FORMAT, version: 1, exportedAt: new Date().toISOString() };
    for (const store of Object.keys(STORES)) dump[store] = (await safe(this.db.getAll(store), `export ${store}`)) || [];
    return dump;
  }

  /** Replace all state with a backup (validated first). Throws on an invalid file. */
  async restoreAll(dump) {
    if (!dump || typeof dump !== 'object' || !Array.isArray(dump.vocab)) throw new Error('Not a Listening Cards backup (no vocab array).');
    const clean = {};
    for (const store of Object.keys(STORES)) {
      const { keyPath } = STORES[store];
      clean[store] = (Array.isArray(dump[store]) ? dump[store] : [])
        .filter((r) => r && typeof r === 'object' && (store === 'reviews' || r[keyPath] !== undefined));
    }
    await this.db.replaceAll(clean);
    await this.load();
  }

  async resetSRS() {
    await safe(this.db.clear('cards'), 'clear cards');
    await safe(this.db.clear('reviews'), 'clear reviews');
    this.cards.clear();
    this.reviews = [];
    this.refitEar();
  }

  async deleteAll() {
    for (const store of Object.keys(STORES)) await safe(this.db.clear(store), `clear ${store}`);
    await this.load();
  }

  /** Counts for tests / debugging (window.__clf.debug()). */
  async debug() {
    const count = async (s) => (await safe(this.db.count(s), `count ${s}`)) ?? -1;
    return {
      dbMode: this.db.mode,
      vocab: await count('vocab'),
      cards: await count('cards'),
      reviews: await count('reviews'),
      memory: { vocab: this.vocab.size, cards: this.cards.size },
      words: this.data.words.length,
      sentences: this.data.sentences.length,
      stats: this.stats(),
      settings: { ...this.settings },
    };
  }
}

export async function createAppState(db, data) {
  return new AppState(db, data).load();
}

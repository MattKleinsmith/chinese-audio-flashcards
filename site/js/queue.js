// queue.js — builds a study session queue from vocab + data + SRS state (pure; no DOM).
// Spec: docs/PLAN.md §5.6 (and the "known token" rule of §4.3).
// Unit-tested in tests/unit/queue.test.mjs.
//
// buildQueue(input) → [{ cardId, kind, ref, add?, unlocks? }]
//   add: { s, t?, p? } marks a brand-new word that joins the vocab when it is first graded
//   unlocks: how many sentences that word makes comprehensible
// queueStats(input) → { words: {due,new,waiting}, listen: {due,new,waiting,passed,total},
//                       sentences: {due,new}, hsk: {read,total,levels,extra}, sentencesUnlocked, sentencesTotal }
// `listen.total` is what there is to catch up with: words passed by sight that have a recording.
// `hsk` counts the whole syllabus (hskLevels), and which of it has been passed by sight;
// `extra` is the words passed by sight that are not in it.
// `newLevels` in words lists the HSK levels of the next new words (0 = not in HSK), lowest first.
//
// Three independent modes:
//   words      see a word     cards `word:<id>`      every vocab word, plus new words to learn
//   listen     hear a word    cards `listen:<id>`    vocab words with a recording; starts from zero
//   sentences  hear a sentence  `sentence:<id>`      sentences made of words passed in `listen`
//
// input = {
//   mode: 'words' | 'listen' | 'sentences',
//   vocab: Map<s, entry> | Array<entry> | Set<string>   (iteration order = insertion order)
//   words: Array<word>          words.json
//   sentences: Array<sentence>  sentences.json
//   cards: Map<cardId, { cardId, kind, ref, state, suspended?, introducedAt? }>
//   settings: { newWords, newListening, newSentences, threshold, sessionSize, dayStart }
//   lookup: (s, t) → entry      optional; resolves words that have no audio (text cards)
//   hskLevels: Map<s, level>    optional; the words that may be introduced as new
//   suspendedClips: Set<clipKey>   (clip.id, or clip.file for sentence clips)
//   nowMs, extra (ignore daily new caps, for "Study more"), exclude: Set<cardId>
// }

import { endOfToday, startOfDay, DAY } from './scheduler.js';

/**
 * Tokens that always count as "known" when deciding whether a sentence is comprehensible:
 * high-frequency function words / pronouns. Keep ≤ 40 items. The pipeline duplicates this list
 * (pipeline/select_sentences.py) — keep this a single-line array literal of quoted strings so
 * a test can read both files and compare them.
 */
export const ALWAYS_KNOWN = ['的', '了', '是', '在', '我', '你', '他', '她', '它', '们', '不', '吗', '呢', '吧', '啊', '和', '有', '这', '那', '也', '就', '都', '很', '会', '要', '说', '个', '一', '着', '过', '地', '得', '我们', '你们', '他们', '她们', '这个', '那个'];

const ALWAYS_KNOWN_SET = new Set(ALWAYS_KNOWN);
const UNKNOWN_HISTORY_DAYS = 3650; // a vocab word never reviewed scores like "10 years ago"

export const DEFAULT_QUEUE_SETTINGS = {
  newWords: 8, newListening: 20, newSentences: 10, threshold: 0, sessionSize: 20, dayStart: 4,
};

/** Key used to suspend a clip ("Report bad audio"). */
export function clipKey(clip) {
  return clip ? clip.id || clip.file : '';
}

/** Reported clips that are still in the data (a repaired clip gets a new id): [{ key, text }]. */
export function reportedClips(suspended, words, sentences) {
  if (!suspended.size) return [];
  const out = [];
  for (const w of words) for (const c of w.clips || []) if (suspended.has(clipKey(c))) out.push({ key: clipKey(c), text: w.s });
  for (const s of sentences) if (s.clip && suspended.has(clipKey(s.clip))) out.push({ key: clipKey(s.clip), text: s.text });
  return out;
}

// Per-array index cache so repeated calls on the same data do not rebuild maps.
const wordIndexCache = new WeakMap();
function wordIndex(words) {
  let idx = wordIndexCache.get(words);
  if (!idx) {
    const byS = new Map(); const byT = new Map();
    for (const w of words) {
      if (!w || !w.s) continue;
      if (!byS.has(w.s)) byS.set(w.s, w);
      if (w.t && !byT.has(w.t)) byT.set(w.t, w);
    }
    idx = { byS, byT };
    wordIndexCache.set(words, idx);
  }
  return idx;
}

/** Find the words.json entry for a vocab word (simplified first, traditional fallback). */
export function lookupWord(words, s, t) {
  const { byS, byT } = wordIndex(words);
  return byS.get(s) || (t && byS.get(t)) || byT.get(s) || (t && byT.get(t)) || undefined;
}

/** Normalise the vocab input into an ordered array of entries and a Set of strings. */
function normaliseVocab(vocab) {
  let list;
  if (vocab instanceof Map) list = [...vocab.values()];
  else if (vocab instanceof Set) list = [...vocab].map((s) => ({ s }));
  else list = (vocab || []).map((v) => (typeof v === 'string' ? { s: v } : v));
  const set = new Set(list.map((v) => v.s));
  return { list, set };
}

/** A token is known iff in vocab, in ALWAYS_KNOWN, or a single digit / Latin char. */
export function isKnownToken(tok, vocabSet) {
  return vocabSet.has(tok) || ALWAYS_KNOWN_SET.has(tok) || /^[0-9A-Za-z０-９Ａ-Ｚａ-ｚ]$/.test(tok);
}

/** Token strings of a sentence, from its [start,end) spans. */
export function sentenceTokens(sentence) {
  const chars = sentence.chars || [...(sentence.text || '')];
  return (sentence.tokens || []).map(([a, b]) => chars.slice(a, b).join(''));
}

/**
 * Number of unknown tokens and whether ≥ 1 token is a real word (not a stoplist word) from
 * `anchors`, by default the vocab itself.
 */
export function sentenceKnowledge(sentence, vocabSet, anchors = vocabSet) {
  let unknown = 0; let hasVocab = false;
  for (const tok of sentenceTokens(sentence)) {
    if (!isKnownToken(tok, vocabSet)) unknown++;
    else if (anchors.has(tok) && !ALWAYS_KNOWN_SET.has(tok)) hasVocab = true;
  }
  return { unknown, hasVocab };
}

/** Sentence is unlocked at the given unknown-token threshold. */
export function isSentenceUnlocked(sentence, vocabSet, threshold = 0, anchors = vocabSet) {
  const { unknown, hasVocab } = sentenceKnowledge(sentence, vocabSet, anchors);
  return hasVocab && unknown <= threshold;
}

/**
 * Choose up to `count` words to introduce, one at a time. Two orders:
 *   byLevel   (new words to read) finish each HSK level before the next. Every word of the level
 *             counts, in a sentence or not; within it, those that unlock a sentence come first.
 *   otherwise (words to hear) only words that unlock a sentence, or bring one closest; among
 *             equals, the lowest HSK level first.
 * Ties go to the word that unlocks the most sentences. Each pick counts as known for the next one,
 * so a batch can build towards a sentence together.
 */
export function pickNewWords({ sentences, vocabSet, hskLevels, byLevel = false, threshold = 0, count, eligible = () => true }) {
  const locked = [];
  for (const s of sentences) {
    const unknown = new Set(sentenceTokens(s).filter((tok) => !isKnownToken(tok, vocabSet)));
    if (unknown.size > threshold) locked.push(unknown);
  }
  const ok = new Map();
  const usable = (tok) => {
    if (!ok.has(tok)) ok.set(tok, (hskLevels.get(tok) || 0) >= 1 && eligible(tok));
    return ok.get(tok);
  };
  // byLevel: the words still to learn, level by level; a level is used up before the next one opens.
  const levels = byLevel ? [...new Set(hskLevels.values())].filter((l) => l >= 1).sort((a, b) => a - b) : [];
  const remaining = (level) => [...hskLevels].filter(([s, l]) => l === level && !vocabSet.has(s) && usable(s)).map(([s]) => s);
  let pool = null; // Set of the words that may be picked now, or null for any
  const picks = [];
  while (picks.length < count) {
    if (byLevel) {
      while (!pool?.size && levels.length) pool = new Set(remaining(levels.shift()));
      if (!pool?.size) break;
    }
    const best = new Map(); // word → { away, n }: n sentences that are `away` words from unlocking
    for (const s of pool || []) best.set(s, { away: Infinity, n: 0 });
    for (const unknown of locked) {
      const away = unknown.size - threshold;
      if (away < 1) continue;
      for (const tok of unknown) {
        if (pool ? !pool.has(tok) : !usable(tok)) continue;
        const b = best.get(tok);
        if (!b || away < b.away) best.set(tok, { away, n: 1 });
        else if (away === b.away) b.n++;
      }
    }
    const rank = ([s, b]) => [b.away, hskLevels.get(s), -b.n];
    let top = null;
    for (const e of best) {
      if (!top) { top = e; continue; }
      const a = rank(e); const b = rank(top);
      const i = a.findIndex((x, k) => x !== b[k]);
      if (i >= 0 ? a[i] < b[i] : e[0] < top[0]) top = e;
    }
    if (!top) break;
    const [s, { away, n }] = top;
    picks.push({ s, unlocks: away === 1 ? n : 0 });
    pool?.delete(s);
    for (const unknown of locked) unknown.delete(s);
  }
  return picks;
}

/** Finished its learning steps at least once (a later lapse does not undo that). */
export const passed = (card) => !!card && !!card.state && (card.state.status === 'review' || card.state.lapseIvl != null);

const usable = (card) => !card || !card.suspended;
const isNew = (card) => !card || !card.state || card.state.status === 'new';

/** Everything that can be studied at all, before due dates and daily limits. */
function candidates(input) {
  const settings = { ...DEFAULT_QUEUE_SETTINGS, ...(input.settings || {}) };
  const words = input.words || [];
  const sentences = input.sentences || [];
  const cards = input.cards || new Map();
  const suspendedClips = input.suspendedClips || new Set();
  const { list: vocabList, set: vocabSet } = normaliseVocab(input.vocab);
  const resolve = (s, t) => lookupWord(words, s, t) || (input.lookup ? input.lookup(s, t) : undefined);
  const hasClip = (w) => (w.clips || []).some((c) => !suspendedClips.has(clipKey(c)));

  // 1. Word cards. Reading: every vocab word, except those marked known elsewhere. Listening: every
  //    vocab word with a usable recording, once it is past its first reading steps.
  const wordCands = []; const listenCands = [];
  const seenWords = new Set();
  // Words known by ear, for sentences. A word that cannot be tested by ear (no recording, or its
  // listening card is suspended) counts as soon as it is in the vocab, or its sentences would stay
  // locked forever; `heard` holds only the words really passed.
  const earSet = new Set(); const heard = new Set();
  let listenTotal = 0; let extraRead = 0; const hskRead = new Map(); // level → words read
  vocabList.forEach((v, order) => {
    const w = resolve(v.s, v.t);
    const listenCard = w && cards.get(`listen:${w.id}`);
    const testable = !!w && hasClip(w) && usable(listenCard);
    if (!testable) earSet.add(v.s);
    else if (passed(listenCard)) { earSet.add(v.s); heard.add(v.s); }
    if (!w || seenWords.has(w.id)) return;
    seenWords.add(w.id);
    const read = !!v.known || passed(cards.get(`word:${w.id}`));
    if (read) { const level = input.hskLevels?.get(v.s); if (level) hskRead.set(level, (hskRead.get(level) || 0) + 1); else extraRead++; }
    const cand = { ref: w.id, word: w, order, addedAt: v.addedAt || 0 };
    if (!v.known) wordCands.push({ ...cand, cardId: `word:${w.id}`, kind: 'word' });
    if (!testable) return;
    if (read || heard.has(v.s)) listenTotal++;
    const reading = cards.get(`word:${w.id}`);
    if (v.known || !reading || passed(reading) || !isNew(listenCard)) listenCands.push({ ...cand, s: v.s, cardId: `listen:${w.id}`, kind: 'listen' });
  });

  // 2. Sentence cards: every word known by ear (up to `threshold` misses), at least one of them tested.
  const goodSentences = sentences.filter((s) => s && s.id && s.clip && !suspendedClips.has(clipKey(s.clip)));
  const sentCands = goodSentences.filter((s) => isSentenceUnlocked(s, earSet, settings.threshold, heard))
    .map((s) => ({ cardId: `sentence:${s.id}`, kind: 'sentence', ref: s.id, sentence: s }));

  return { settings, words, cards, vocabSet, resolve, wordCands, listenCands, sentCands, goodSentences, earSet, heard, listenTotal, hskRead, extraRead };
}

/** Sentences unlocked now, out of all: { unlocked, total }. `cards` overrides input.cards. */
export function unlockProgress(input, cards = input.cards) {
  const { sentCands, goodSentences } = candidates({ ...input, cards });
  return { unlocked: sentCands.length, total: goodSentences.length };
}

/** Shared analysis used by buildQueue and queueStats. */
function analyse(input) {
  const {
    settings, words, cards, vocabSet, resolve, wordCands, listenCands, sentCands, goodSentences,
    earSet, heard, listenTotal, hskRead, extraRead,
  } = candidates(input);
  const now = input.nowMs ?? Date.now();
  const exclude = input.exclude || new Set();
  const eod = endOfToday(now, settings.dayStart);
  const sod = startOfDay(now, settings.dayStart);
  const dueOf = (card) => card.state.due;

  // Introduced-today counts (per-day caps on new cards).
  const newToday = { word: 0, listen: 0, sentence: 0, ...(input.newToday || {}) };
  if (!input.newToday) {
    for (const c of cards.values()) if (c.introducedAt && c.introducedAt >= sod) newToday[c.kind] = (newToday[c.kind] || 0) + 1;
  }

  const split = (cands) => {
    const due = []; const fresh = [];
    for (const c of cands) {
      if (exclude.has(c.cardId)) continue;
      const card = cards.get(c.cardId);
      if (!usable(card)) continue;
      if (isNew(card)) fresh.push(c);
      else if (dueOf(card) <= eod) due.push({ ...c, due: dueOf(card) });
    }
    due.sort((a, b) => a.due - b.due);
    return { due, fresh };
  };

  const W = split(wordCands);
  const L = split(listenCands);
  const S = split(sentCands);

  // 3a. New word cards: HSK order (0 = not in HSK → last), then insertion order.
  const byLevel = (a, b) => ((a.word.hsk || 99) - (b.word.hsk || 99)) || (a.addedAt - b.addedAt) || (a.order - b.order);
  W.fresh.sort(byLevel);
  L.fresh.sort(byLevel);

  // 3b. New sentence cards: cover the words heard least recently first.
  const lastReviewOf = (tok) => {
    const w = lookupWord(words, tok);
    const card = w && cards.get(`listen:${w.id}`);
    return card && card.state && card.state.lastReview;
  };
  for (const c of S.fresh) {
    let score = 0;
    for (const tok of sentenceTokens(c.sentence)) {
      if (!heard.has(tok) || ALWAYS_KNOWN_SET.has(tok)) continue;
      const last = lastReviewOf(tok);
      score += last ? Math.max(0, (now - last) / DAY) : UNKNOWN_HISTORY_DAYS;
    }
    c.score = score;
  }
  S.fresh.sort((a, b) => (b.score - a.score) || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));

  const size = Math.max(1, settings.sessionSize | 0);
  const capW = input.extra ? size : Math.max(0, settings.newWords - newToday.word);
  const capS = input.extra ? size : Math.max(0, settings.newSentences - newToday.sentence);

  // 4. New words wait until every due word has been reviewed. Words already in the vocab but never
  //    studied come first, then new HSK words chosen by pickNewWords.
  let newW = W.fresh.slice(0, capW);
  if (newW.length < capW && input.hskLevels) {
    const picks = pickNewWords({
      sentences: goodSentences,
      vocabSet, hskLevels: input.hskLevels, byLevel: true, threshold: settings.threshold, count: capW - newW.length,
      eligible: (s) => {
        const w = resolve(s);
        if (!w || exclude.has(`word:${w.id}`)) return false;
        const card = cards.get(`word:${w.id}`);
        return usable(card) && isNew(card);
      },
    });
    newW = newW.concat(picks.map(({ s, unlocks }) => {
      const w = resolve(s);
      return { cardId: `word:${w.id}`, kind: 'word', ref: w.id, unlocks, add: { s, ...(w.t && w.t !== s ? { t: w.t } : {}), ...(w.p ? { p: w.p } : {}) } };
    }));
  }
  const newLevels = [...new Set(newW.map((c) => (c.word || resolve(c.add.s)).hsk || 0))].sort((a, b) => (a || 99) - (b || 99));
  const waitingW = W.due.length ? newW.length : 0;
  if (waitingW) newW = [];

  // 5. Words not yet tested by ear: first those that complete a sentence whose words can all be
  //    read already, then the rest by HSK level. Reviews come first here too.
  const capL = input.extra ? size : Math.max(0, settings.newListening - newToday.listen);
  const freshL = new Map(L.fresh.map((c) => [c.s, c]));
  let newL = pickNewWords({
    sentences: goodSentences.filter((s) => sentenceKnowledge(s, vocabSet).unknown <= settings.threshold),
    vocabSet: earSet, hskLevels: new Map(L.fresh.map((c) => [c.s, c.word.hsk || 99])), threshold: settings.threshold, count: capL,
  }).map(({ s, unlocks }) => ({ ...freshL.get(s), unlocks }));
  const picked = new Set(newL.map((c) => c.cardId));
  newL = newL.concat(L.fresh.filter((c) => !picked.has(c.cardId)).slice(0, capL - newL.length));
  const waitingL = L.due.length ? newL.length : 0;
  if (waitingL) newL = [];

  return { W, L, S, newW, newL, newLevels, waitingW, waitingL, capS, size, sentCands, heard, listenTotal, hskRead, extraRead, sentencesTotal: goodSentences.length };
}

const strip = (c) => ({ cardId: c.cardId, kind: c.kind, ref: c.ref, ...(c.add ? { add: c.add } : {}), ...(c.unlocks !== undefined ? { unlocks: c.unlocks } : {}) });

/** Build the ordered queue for one session (see module header for input). */
export function buildQueue(input) {
  const { W, L, S, newW, newL, capS, size } = analyse(input);
  const newS = S.fresh.slice(0, capS);
  let q;
  switch (input.mode) {
    case 'sentences': q = [...S.due, ...newS]; break;
    case 'listen': q = [...L.due, ...newL]; break;
    case 'words':
    default: q = [...W.due, ...newW]; break;
  }
  return q.slice(0, size).map(strip);
}

/** Words read out of the syllabus, in all and per level: { read, total, levels: [{ level, read, total }] }. */
function hskProgress(hskLevels = new Map(), readByLevel) {
  const totals = new Map();
  for (const level of hskLevels.values()) totals.set(level, (totals.get(level) || 0) + 1);
  const levels = [...totals].sort((a, b) => a[0] - b[0]).map(([level, total]) => ({ level, read: readByLevel.get(level) || 0, total }));
  return { read: levels.reduce((n, l) => n + l.read, 0), total: hskLevels.size, levels };
}

/** Counts for the home screen tiles and stats. */
export function queueStats(input) {
  const { W, L, S, newW, newL, newLevels, waitingW, waitingL, capS, sentCands, heard, listenTotal, hskRead, extraRead, sentencesTotal } = analyse(input);
  return {
    words: { due: W.due.length, new: newW.length, waiting: waitingW, newLevels },
    listen: { due: L.due.length, new: newL.length, waiting: waitingL, passed: heard.size, total: listenTotal },
    sentences: { due: S.due.length, new: Math.min(capS, S.fresh.length) },
    hsk: { ...hskProgress(input.hskLevels, hskRead), extra: extraRead },
    sentencesUnlocked: sentCands.length,
    sentencesTotal,
  };
}

/**
 * Order a word's readings for a given spoken pinyin (numeric, space-separated): the reading whose
 * syllables match what was said (ignoring tones, then preferring equal tones) comes first.
 * Pure; unit-tested. Returns a new array.
 */
export function orderReadings(readings, spoken) {
  const syl = (p) => String(p || '').trim().split(/\s+/).filter(Boolean);
  const base = (x) => x.replace(/[1-5]$/, '');
  const said = syl(spoken);
  const score = (r) => {
    const s = syl(r.p);
    if (s.length !== said.length) return -1;
    if (s.some((x, i) => base(x) !== base(said[i]))) return 0;
    return 1 + s.filter((x, i) => x === said[i]).length;
  };
  return readings.map((r, i) => ({ r, i, sc: score(r) })).sort((a, b) => b.sc - a.sc || a.i - b.i).map((x) => x.r);
}

// queue.js — builds a study session queue from vocab + data + SRS state (pure; no DOM).
// Spec: docs/PLAN.md §5.6 (and the "known token" rule of §4.3).
// Unit-tested in tests/unit/queue.test.mjs.
//
// buildQueue(input) → [{ cardId, kind, ref, add?, unlocks? }]
//   add: { s, t?, p? } marks a brand-new word that joins the vocab when it is first graded
//   unlocks: how many sentences that word makes comprehensible
// queueStats(input) → { listen: {due,new,waiting,later,passed}, sentences: {due,new}, words: {ear,sight,total,levels},
//                       sentencesUnlocked, sentencesTotal }
// `words` is how far along the vocabulary is, in all and per level ({ level, ear, sight, total },
// lowest first; level 0 = extra words, outside HSK): passed by ear, passed by sight only, out of all.
//
// Two modes:
//   listen     hear a word      cards `listen:<id>`     words known by sight that are likely to be
//                                                     misheard first, then new HSK words
//   sentences  hear a sentence  cards `sentence:<id>`   sentences made of words passed in `listen`
// Cards `word:<id>` hold what is known by sight (carried over from Hack Chinese, or passed when the
// app still had a reading mode). They are not studied any more; they decide which words come first.
//
// A word known well by sight (STRONG days between reviews or more) is taken to be understood by ear until
// it is missed: it counts as known in sentences, and unless it is likely to be misheard (ear.js) its
// first hearing waits for the date it had by sight.
//
// input = {
//   mode: 'listen' | 'sentences',
//   vocab: Map<s, entry> | Array<entry> | Set<string>   (iteration order = insertion order)
//   words: Array<word>          words.json
//   sentences: Array<sentence>  sentences.json
//   cards: Map<cardId, { cardId, kind, ref, state, suspended?, introducedAt? }>
//   settings: { newWords, newSentences, threshold, sessionSize, dayStart }
//             newWords: per day, only words not known by sight; words known by sight have no limit
//   lookup: (s, t) → entry      optional; resolves words that have no audio (text cards)
//   hskLevels: Map<s, level>    optional; the words that may be introduced as new
//   ear: { risk(wordId) → 0–1, since }   optional; chance of mishearing a word, and when first hearings
//                               began to follow the dates by sight. Without it nothing waits.
//   suspendedClips: Set<clipKey>   (clip.id, or clip.file for sentence clips)
//   nowMs, extra (ignore daily new caps, for "Study more")
//   exclude: Set<cardId>        already queued or skipped in this session; new ones use up the daily caps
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
export const STRONG = 21; // days between reviews by sight
export const RISKY = 0.1; // hear a word now if it is missed at least 1 time in 10
const MARKED_KNOWN = 180; // days, for words marked known in Hack Chinese (no schedule there)
const UNKNOWN_HISTORY_DAYS = 3650; // a vocab word never reviewed scores like "10 years ago"

export const DEFAULT_QUEUE_SETTINGS = {
  newWords: 8, newSentences: 10, threshold: 0, sessionSize: 20, dayStart: 4,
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

/** How much context a sentence needs to make sense: 1 stands alone … 5 hardly makes sense alone. */
const context = (s) => s.ctx || 3;

/**
 * Choose up to `count` unknown words to introduce, one at a time, finishing each HSK level before the
 * next. Every word of the level counts, in a sentence or not; within it, those that unlock a sentence,
 * or bring one closest, come first; among equals, the one with the sentence that best stands alone,
 * then the one that unlocks the most. Each pick counts as known for the next one,
 * so a batch can build towards a sentence together.
 */
export function pickNewWords({ sentences, vocabSet, hskLevels, threshold = 0, count, eligible = () => true }) {
  const locked = [];
  for (const s of sentences) {
    const unknown = new Set(sentenceTokens(s).filter((tok) => !isKnownToken(tok, vocabSet)));
    if (unknown.size > threshold) locked.push({ unknown, ctx: context(s) });
  }
  const ok = new Map();
  const usable = (tok) => {
    if (!ok.has(tok)) ok.set(tok, (hskLevels.get(tok) || 0) >= 1 && eligible(tok));
    return ok.get(tok);
  };
  // The words still to learn, level by level; a level is used up before the next one opens.
  const levels = [...new Set(hskLevels.values())].filter((l) => l >= 1).sort((a, b) => a - b);
  const remaining = (level) => [...hskLevels].filter(([s, l]) => l === level && !vocabSet.has(s) && usable(s)).map(([s]) => s);
  let pool = new Set(); // the words that may be picked now
  const picks = [];
  while (picks.length < count) {
    while (!pool.size && levels.length) pool = new Set(remaining(levels.shift()));
    if (!pool.size) break;
    const best = new Map(); // word → { away, n, ctx }: n sentences that are `away` words from unlocking, the clearest rated ctx
    for (const s of pool) best.set(s, { away: Infinity, n: 0, ctx: 9 });
    for (const { unknown, ctx } of locked) {
      const away = unknown.size - threshold;
      if (away < 1) continue;
      for (const tok of unknown) {
        const b = best.get(tok);
        if (!b) continue;
        if (away < b.away) best.set(tok, { away, n: 1, ctx });
        else if (away === b.away) { b.n++; b.ctx = Math.min(b.ctx, ctx); }
      }
    }
    const rank = ([, b]) => [b.away, b.ctx, -b.n];
    let top = null;
    for (const e of best) {
      if (!top) { top = e; continue; }
      const a = rank(e); const b = rank(top);
      const i = a.findIndex((x, k) => x !== b[k]);
      if (i >= 0 ? a[i] < b[i] : e[0] < top[0]) top = e;
    }
    const [s, { away, n }] = top;
    picks.push({ s, unlocks: away === 1 ? n : 0 });
    pool.delete(s);
    for (const { unknown } of locked) unknown.delete(s);
  }
  return picks;
}

/** Finished its learning steps at least once (a later lapse does not undo that). */
export const passed = (card) => !!card && !!card.state && (card.state.status === 'review' || card.state.lapseIvl != null);

/** Days between reviews of a word by sight; 0 if it is not known by sight. */
export function sightInterval(vocabEntry, wordCard) {
  if (vocabEntry?.known) return MARKED_KNOWN;
  return passed(wordCard) ? Math.max(1, wordCard.state.interval || 1) : 0;
}

/** 0–1, evenly spread, always the same for the same id. */
const spread = (id) => { let n = 7; for (const ch of id) n = (Math.imul(n, 31) + ch.charCodeAt(0)) >>> 0; return (Math.imul(n ^ (n >>> 15), 0x2c1b3c6d) >>> 0) / 2 ** 32; };

/**
 * When a word known well by sight is first heard, if nothing says sooner: its date by sight. Dates that
 * had passed already when this started (`since`) are spread over half an interval, not piled up.
 */
export function firstHearing(ref, interval, wordCard, since) {
  const due = wordCard?.state?.due ?? 0;
  return due > since ? due : since + spread(ref) * (interval / 2) * DAY;
}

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

  // 1. Words: every vocab word with a usable recording.
  const listenCands = [];
  const seenWords = new Set();
  // Words known by ear, for sentences. A word that cannot be tested by ear (no recording, or its
  // listening card is suspended) counts as soon as it is in the vocab, or its sentences would stay
  // locked forever; `heard` holds only the words really passed.
  const earSet = new Set(); const heard = new Set();
  const anchors = new Set(); // heard, and words known so well by sight that the ear is trusted too
  const sight = new Set(); // word ids passed by sight
  const progress = new Map(); // level → { ear, sight, total }
  const at = (level) => progress.get(level) || progress.set(level, { level, ear: 0, sight: 0, total: 0 }).get(level);
  for (const level of (input.hskLevels || new Map()).values()) at(level).total++;
  vocabList.forEach((v, order) => {
    const w = resolve(v.s, v.t);
    const listenCard = w && cards.get(`listen:${w.id}`);
    const testable = !!w && hasClip(w) && usable(listenCard);
    if (!testable) earSet.add(v.s);
    else if (passed(listenCard)) { earSet.add(v.s); heard.add(v.s); anchors.add(v.s); }
    if (!w || seenWords.has(w.id)) return;
    seenWords.add(w.id);
    const interval = sightInterval(v, cards.get(`word:${w.id}`));
    const read = interval > 0;
    if (testable && interval >= STRONG && isNew(listenCard)) { earSet.add(v.s); anchors.add(v.s); }
    if (read) sight.add(w.id);
    const level = input.hskLevels?.get(v.s) || 0;
    if (!level) at(0).total++;
    if (passed(listenCard)) at(level).ear++;
    else if (read) at(level).sight++;
    if (testable) listenCands.push({ ref: w.id, word: w, read, interval, order, addedAt: v.addedAt || 0, s: v.s, cardId: `listen:${w.id}`, kind: 'listen' });
  });

  // 2. Sentence cards: every word known by ear (up to `threshold` misses), at least one of them tested.
  const goodSentences = sentences.filter((s) => s && s.id && s.clip && !suspendedClips.has(clipKey(s.clip)));
  const sentCands = goodSentences.filter((s) => isSentenceUnlocked(s, earSet, settings.threshold, anchors))
    .map((s) => ({ cardId: `sentence:${s.id}`, kind: 'sentence', ref: s.id, sentence: s }));

  return { settings, words, cards, vocabSet, resolve, hasClip, listenCands, sentCands, goodSentences, anchors, heard, sight, progress };
}

/** Sentences unlocked now, out of all: { unlocked, total }. `cards` overrides input.cards. */
export function unlockProgress(input, cards = input.cards) {
  const { sentCands, goodSentences } = candidates({ ...input, cards });
  return { unlocked: sentCands.length, total: goodSentences.length };
}

/** Shared analysis used by buildQueue and queueStats. */
function analyse(input) {
  const {
    settings, words, cards, vocabSet, resolve, hasClip, listenCands, sentCands, goodSentences,
    anchors, heard, sight, progress,
  } = candidates(input);
  const now = input.nowMs ?? Date.now();
  const exclude = input.exclude || new Set();
  const eod = endOfToday(now, settings.dayStart);
  const sod = startOfDay(now, settings.dayStart);
  const dueOf = (card) => card.state.due;

  // Introduced-today counts (per-day caps on new cards). `unread` is the words among them that were
  // not known by sight; the others have no cap.
  const newToday = { unread: 0, sentence: 0, ...(input.newToday || {}) };
  const count = (cardId) => {
    const [kind, ref] = cardId.split(/:(.*)/s);
    if (kind === 'sentence') newToday.sentence++;
    else if (kind === 'listen' && !sight.has(ref)) newToday.unread++;
  };
  if (!input.newToday) for (const c of cards.values()) if (c.introducedAt >= sod) count(c.cardId);
  for (const id of exclude) if (isNew(cards.get(id))) count(id);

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

  const L = split(listenCands);
  const S = split(sentCands);

  // 3a. New words: HSK order (0 = not in HSK → last), then insertion order.
  const byLevel = (a, b) => ((a.word.hsk || 99) - (b.word.hsk || 99)) || (a.addedAt - b.addedAt) || (a.order - b.order);
  L.fresh.sort(byLevel);

  // 3b. New sentence cards: those that make sense on their own first; among equals, cover the words
  //     heard least recently.
  const lastReviewOf = (tok) => {
    const w = lookupWord(words, tok);
    const card = w && cards.get(`listen:${w.id}`);
    return card && card.state && card.state.lastReview;
  };
  for (const c of S.fresh) {
    let score = 0;
    for (const tok of sentenceTokens(c.sentence)) {
      if (!anchors.has(tok) || ALWAYS_KNOWN_SET.has(tok)) continue;
      const last = lastReviewOf(tok);
      score += last ? Math.max(0, (now - last) / DAY) : UNKNOWN_HISTORY_DAYS;
    }
    c.score = score;
  }
  S.fresh.sort((a, b) => (context(a.sentence) - context(b.sentence)) || (b.score - a.score) || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));

  const size = Math.max(1, settings.sessionSize | 0);
  const capU = input.extra ? size : Math.max(0, settings.newWords - newToday.unread);
  const capS = input.extra ? size : Math.max(0, settings.newSentences - newToday.sentence);

  // 4. New words to hear. First the ones known by sight that are weak or likely to be misheard, the
  //    likeliest first, as many as you like. The others come when their date by sight does.
  const known = L.fresh.filter((c) => c.read).map((c) => ({ ...c, risk: input.ear ? input.ear.risk(c.ref) : 1 }));
  const later = (c) => c.interval >= STRONG && c.risk < RISKY
    && firstHearing(c.ref, c.interval, cards.get(`word:${c.ref}`), input.ear.since) > eod;
  const sightNew = known.filter((c) => !later(c)).sort((a, b) => b.risk - a.risk);

  // 5. Then words not known at all: vocab words never studied, then the HSK syllabus level by level.
  let unread = L.fresh.filter((c) => !c.read).slice(0, capU);
  if (unread.length < capU && input.hskLevels) {
    unread = unread.concat(pickNewWords({
      sentences: goodSentences,
      vocabSet, hskLevels: input.hskLevels, threshold: settings.threshold, count: capU - unread.length,
      eligible: (s) => {
        const w = resolve(s);
        if (!w || !hasClip(w) || exclude.has(`listen:${w.id}`)) return false;
        const card = cards.get(`listen:${w.id}`);
        return usable(card) && isNew(card);
      },
    }).map(({ s, unlocks }) => {
      const w = resolve(s);
      return { cardId: `listen:${w.id}`, kind: 'listen', ref: w.id, unlocks, add: { s, ...(w.t && w.t !== s ? { t: w.t } : {}), ...(w.p ? { p: w.p } : {}) } };
    }));
  }

  // 6. Unknown words wait until every due word has been reviewed. Words known by sight only wait for
  //    the reviews that are ready: a word in its learning steps comes back when its minutes are up,
  //    or once there is nothing else.
  const waitingL = L.due.length ? unread.length : 0;
  if (waitingL) unread = [];
  const ready = (c) => c.due <= now || cards.get(c.cardId).state.status === 'review';
  const listenQueue = [...L.due.filter(ready), ...sightNew, ...L.due.filter((c) => !ready(c)), ...unread];

  return { L, S, listenQueue, newCount: sightNew.length + unread.length, waitingL, later: known.length - sightNew.length, capS, size, sentCands, heard, progress, sentencesTotal: goodSentences.length };
}

const strip = (c) => ({ cardId: c.cardId, kind: c.kind, ref: c.ref, ...(c.add ? { add: c.add } : {}), ...(c.unlocks !== undefined ? { unlocks: c.unlocks } : {}) });

/** Build the ordered queue for one session (see module header for input). */
export function buildQueue(input) {
  const { S, listenQueue, capS, size } = analyse(input);
  const q = input.mode === 'sentences' ? [...S.due, ...S.fresh.slice(0, capS)] : listenQueue;
  return q.slice(0, size).map(strip);
}

/** Counts for the home screen tiles and stats. */
export function queueStats(input) {
  const { L, S, newCount, waitingL, later, capS, sentCands, heard, progress, sentencesTotal } = analyse(input);
  const levels = [...progress.values()].sort((a, b) => a.level - b.level);
  const sum = (key) => levels.reduce((n, l) => n + l[key], 0);
  return {
    listen: { due: L.due.length, new: newCount, waiting: waitingL, later, passed: heard.size },
    sentences: { due: S.due.length, new: Math.min(capS, S.fresh.length) },
    words: { ear: sum('ear'), sight: sum('sight'), total: sum('total'), levels },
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

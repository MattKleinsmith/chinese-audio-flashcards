// queue.test.mjs — session queue building (site/js/queue.js, PLAN §5.6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildQueue, queueStats, pickNewWords, ALWAYS_KNOWN, isKnownToken, isSentenceUnlocked, unlockProgress, lookupWord,
} from '../../site/js/queue.js';
import { newCardState, MINUTE, DAY } from '../../site/js/scheduler.js';

const NOW = new Date(2026, 8, 25, 12, 0).getTime();

const wid = (s) => 'w_' + [...s].map((c) => c.codePointAt(0).toString(16)).join('_');
const word = (s, hsk, t = s) => ({ id: wid(s), s, t, p: '', d: [], hsk, clips: [{ id: `c_${wid(s)}`, src: 'audio-cmn', file: `clips/words/c_${wid(s)}.mp3`, ms: 1000 }] });
const sent = (id, toks) => {
  const text = toks.join('');
  const tokens = []; let i = 0;
  for (const t of toks) { tokens.push([i, i + t.length]); i += t.length; }
  return { id, text, chars: [...text], cp: [...text].map(() => 'a1'), tokens, clip: { src: 'aishell3', file: `clips/sentences/${id}.mp3`, ms: 2000 } };
};

const WORDS = [word('学习', 1, '學習'), word('朋友', 1), word('图书馆', 3, '圖書館'), word('老师', 1, '老師'), word('喜欢', 1, '喜歡'), word('我', 1)];
const SENTS = [
  sent('s1', ['我', '是', '学生']), // 学生 unknown (not in vocab)
  sent('s2', ['我', '喜欢', '图书馆']),
  sent('s3', ['我', '的', '朋友']),
  sent('s4', ['我', '是', '我']), // stoplist only
];
const vocabOf = (...ss) => new Map(ss.map((s, i) => [s, { s, addedAt: i, source: 'import' }]));
const base = (over = {}) => ({
  mode: 'words', words: WORDS, sentences: SENTS, cards: new Map(), nowMs: NOW,
  settings: { newWords: 15, newSentences: 10, threshold: 0, sessionSize: 20, dayStart: 4 },
  ...over,
});
const reviewCard = (cardId, kind, ref, due, extra = {}) => [cardId, {
  cardId, kind, ref, state: { ...newCardState(NOW), status: 'review', interval: 3, due, lastReview: NOW - 3 * DAY }, ...extra,
}];
/** Listening cards already passed, for the given words. */
const heard = (...ss) => ss.map((s) => reviewCard(`listen:${wid(s)}`, 'listen', wid(s), NOW + 9 * DAY));

test('ALWAYS_KNOWN has ≤ 40 unique items, includes the spec list, and is a one-line literal', () => {
  assert.ok(ALWAYS_KNOWN.length <= 40);
  assert.equal(new Set(ALWAYS_KNOWN).size, ALWAYS_KNOWN.length);
  for (const c of '的了是在我你他她它们不吗呢吧啊和有这那也就都很会要说') assert.ok(ALWAYS_KNOWN.includes(c), c);
  const src = readFileSync(new URL('../../site/js/queue.js', import.meta.url), 'utf8');
  assert.match(src, /^export const ALWAYS_KNOWN = \[[^\n]+\];$/m);
});

test('known tokens: vocab, ALWAYS_KNOWN, single digit/Latin', () => {
  const v = new Set(['学习']);
  assert.equal(isKnownToken('学习', v), true);
  assert.equal(isKnownToken('的', v), true);
  assert.equal(isKnownToken('5', v), true);
  assert.equal(isKnownToken('A', v), true);
  assert.equal(isKnownToken('朋友', v), false);
});

test('word candidates: only vocab words present in words.json with a clip', () => {
  const q = buildQueue(base({ vocab: vocabOf('学习', '你好', '朋友') }));
  assert.deepEqual(q.map((c) => c.cardId), [`word:${wid('学习')}`, `word:${wid('朋友')}`]);
  assert.deepEqual(q[0], { cardId: `word:${wid('学习')}`, kind: 'word', ref: wid('学习') });
});

test('traditional vocab entries resolve via the traditional fallback', () => {
  assert.equal(lookupWord(WORDS, '學習').s, '学习');
  const q = buildQueue(base({ vocab: vocabOf('學習') }));
  assert.deepEqual(q.map((c) => c.ref), [wid('学习')]);
});

test('listening skips words whose clips or cards are suspended; reading only cares about its own card', () => {
  const vocab = vocabOf('学习', '朋友');
  const suspendedClips = new Set([`c_${wid('学习')}`]);
  assert.deepEqual(buildQueue(base({ mode: 'listen', vocab, suspendedClips })).map((c) => c.ref), [wid('朋友')]);
  assert.equal(buildQueue(base({ vocab, suspendedClips })).length, 2);
  const cards = new Map([[`word:${wid('朋友')}`, { cardId: `word:${wid('朋友')}`, kind: 'word', ref: wid('朋友'), state: newCardState(NOW), suspended: true }]]);
  assert.deepEqual(buildQueue(base({ vocab, cards })).map((c) => c.ref), [wid('学习')]);
});

test('new words in HSK order, then insertion order', () => {
  const q = buildQueue(base({ vocab: vocabOf('图书馆', '朋友', '学习') }));
  assert.deepEqual(q.map((c) => c.ref), [wid('朋友'), wid('学习'), wid('图书馆')]);
});

test('threshold 0 vs 1', () => {
  const vocab = vocabOf('喜欢', '朋友');
  const cards = new Map(heard('喜欢', '朋友'));
  const t0 = buildQueue(base({ mode: 'sentences', vocab, cards }));
  assert.deepEqual(t0.map((c) => c.ref), ['s3']); // s2 has 图书馆 unknown, s1 学生 unknown
  const t1 = buildQueue(base({ mode: 'sentences', vocab, cards, settings: { ...base().settings, threshold: 1 } }));
  assert.deepEqual(new Set(t1.map((c) => c.ref)), new Set(['s2', 's3']));
  assert.equal(isSentenceUnlocked(SENTS[0], new Set(['我']), 1), false); // only stoplist-known
});

test('ALWAYS_KNOWN tokens count as known but do not unlock alone (imported-word requirement)', () => {
  // s4 = 我是我: all tokens known, but none is a real vocab word → locked even with 我 in vocab.
  const q = buildQueue(base({ mode: 'sentences', vocab: vocabOf('我'), cards: new Map(heard('我')) }));
  assert.deepEqual(q, []);
  const stats = queueStats(base({ vocab: vocabOf('我', '朋友'), cards: new Map(heard('我', '朋友')) }));
  assert.equal(stats.sentencesUnlocked, 1); // s3 我的朋友
});

test('due word cards are sorted by due date and hold back new words until they are done', () => {
  const vocab = vocabOf('学习', '朋友', '老师', '我');
  const cards = new Map([
    reviewCard(`word:${wid('老师')}`, 'word', wid('老师'), NOW + 5 * MINUTE),
    reviewCard(`word:${wid('我')}`, 'word', wid('我'), NOW - DAY),
    reviewCard(`word:${wid('学习')}`, 'word', wid('学习'), NOW + 3 * DAY), // not due today
  ]);
  const q = buildQueue(base({ vocab, cards }));
  assert.deepEqual(q.map((c) => c.ref), [wid('我'), wid('老师')]);
  assert.partialDeepStrictEqual(queueStats(base({ vocab, cards })).words, { due: 2, new: 0, waiting: 1 });
  assert.equal(buildQueue(base({ vocab, cards, extra: true })).length, 2, '"extra" does not get around the reviews');
  for (const c of cards.values()) c.state.due = NOW + 3 * DAY;
  assert.partialDeepStrictEqual(queueStats(base({ vocab, cards })).words, { due: 0, new: 1, waiting: 0 });
});

test('per-day new caps count cards introduced today; extra ignores the cap', () => {
  const vocab = vocabOf('学习', '朋友', '老师', '我');
  const settings = { ...base().settings, newWords: 2 };
  assert.equal(buildQueue(base({ vocab, settings })).length, 2);
  const introduced = new Map([[`word:${wid('我')}`, {
    cardId: `word:${wid('我')}`, kind: 'word', ref: wid('我'), introducedAt: NOW - MINUTE,
    state: { ...newCardState(NOW), status: 'learning', due: NOW + 3 * DAY },
  }]]);
  const q = buildQueue(base({ vocab, settings, cards: introduced }));
  assert.equal(q.length, 1);
  assert.equal(queueStats(base({ vocab, settings, cards: introduced })).words.new, 1);
  assert.equal(buildQueue(base({ vocab, settings, cards: introduced, extra: true })).length, 3);
  assert.equal(buildQueue(base({ vocab, newToday: { word: 2 }, settings })).length, 0);
});

test('session size caps the queue; exclude drops cards', () => {
  const vocab = vocabOf('学习', '朋友', '老师', '我');
  assert.equal(buildQueue(base({ vocab, settings: { ...base().settings, sessionSize: 2 } })).length, 2);
  const q = buildQueue(base({ vocab, exclude: new Set([`word:${wid('学习')}`]) }));
  assert.ok(!q.some((c) => c.ref === wid('学习')));
});

test('new sentences prefer least recently reviewed vocab words', () => {
  const vocab = vocabOf('喜欢', '图书馆', '朋友');
  const cards = new Map(heard('喜欢', '图书馆', '朋友'));
  // 喜欢/图书馆 heard just now; 朋友 a while ago → s3 (我的朋友) first.
  for (const s of ['喜欢', '图书馆']) cards.get(`listen:${wid(s)}`).state.lastReview = NOW;
  const q = buildQueue(base({ mode: 'sentences', vocab, cards }));
  assert.deepEqual(q.map((c) => c.ref), ['s3', 's2']);
});

// ---- New words ---------------------------------------------------------------------------------

const LEVELS = new Map([['学生', 1], ['图书馆', 2], ['飞机', 2], ['经济', 4], ['火车', 2]]);
const LOCKED = [
  sent('a', ['我', '是', '学生']),
  sent('b', ['我', '喜欢', '图书馆']),
  sent('c', ['我', '喜欢', '飞机']), sent('c2', ['飞机', '很', '好']),
  sent('d', ['我', '学习', '经济']),
  sent('e', ['我', '喜欢', '火车', '电影']), // two words away, and 电影 is not an HSK word here
];
const pick = (over = {}) => pickNewWords({ sentences: LOCKED, vocabSet: new Set(['喜欢', '学习', '好']), hskLevels: LEVELS, count: 10, ...over });

test('words to hear: must unlock a sentence, lowest level first, then most sentences', () => {
  assert.deepEqual(pick({ count: 4 }), [{ s: '学生', unlocks: 1 }, { s: '飞机', unlocks: 2 }, { s: '图书馆', unlocks: 1 }, { s: '经济', unlocks: 1 }]);
});

test('new words to read: each HSK level is finished before the next, sentence or not', () => {
  const hskLevels = new Map([...LEVELS, ['她们', 1], ['喜欢', 1], ['雪', 1], ['冰箱', 3]]); // 喜欢 is in the vocab already
  assert.deepEqual(pick({ byLevel: true, hskLevels }).map((x) => [hskLevels.get(x.s), x.s, x.unlocks]), [
    [1, '学生', 1], [1, '她们', 0], [1, '雪', 0], // no level 2 word before these, though 飞机 unlocks two sentences
    [2, '飞机', 2], [2, '图书馆', 1], [2, '火车', 0], [3, '冰箱', 0], [4, '经济', 1]]);
  assert.deepEqual(pick({ byLevel: true, hskLevels, eligible: (s) => s === '冰箱' }).map((x) => x.s), ['冰箱']);
});

test('words to hear: only when nothing is one word away does it look further', () => {
  assert.deepEqual(pick().at(-1), { s: '火车', unlocks: 0 });
  assert.deepEqual(pick({ eligible: (s) => s === '经济' }).map((x) => x.s), ['经济']);
});

test('new words enter the queue with the daily cap, carry vocab data, and wait for due words', () => {
  const lookup = (s) => (LEVELS.has(s) ? { id: wid(s), s, t: s, p: 'x1', d: [], clips: [] } : undefined);
  const vocab = vocabOf('喜欢', '学习', '好');
  const cards = new Map(['喜欢', '学习'].map((s) => reviewCard(`word:${wid(s)}`, 'word', wid(s), NOW + 9 * DAY)));
  const input = base({ sentences: LOCKED, vocab, cards, lookup, hskLevels: LEVELS, settings: { ...base().settings, newWords: 3 } });
  assert.deepEqual(buildQueue(input), [
    { cardId: `word:${wid('学生')}`, kind: 'word', ref: wid('学生'), add: { s: '学生', p: 'x1' }, unlocks: 1 },
    { cardId: `word:${wid('飞机')}`, kind: 'word', ref: wid('飞机'), add: { s: '飞机', p: 'x1' }, unlocks: 2 },
    { cardId: `word:${wid('图书馆')}`, kind: 'word', ref: wid('图书馆'), add: { s: '图书馆', t: '圖書館' }, unlocks: 1 },
  ]);
  cards.get(`word:${wid('学习')}`).state.due = NOW - DAY;
  assert.deepEqual(buildQueue(input).map((c) => c.ref), [wid('学习')]);
  assert.partialDeepStrictEqual(queueStats(input).words, { due: 1, new: 0, waiting: 3 });
});

test('words without a recording are studied too; words marked known never are', () => {
  const lookup = (s) => (s === '冰茶' ? { id: wid(s), s, t: s, p: 'bing1 cha2', d: [], clips: [] } : undefined);
  const vocab = vocabOf('冰茶', '朋友');
  vocab.get('朋友').known = true;
  assert.deepEqual(buildQueue(base({ vocab, lookup })).map((c) => c.ref), [wid('冰茶')]);
});

// ---- Listening is tracked separately --------------------------------------------------------------

const listenBase = (over = {}) => base({ mode: 'listen', settings: { ...base().settings, newListening: 20 }, ...over });

test('listening starts from zero however well the words are read, and has its own daily cap', () => {
  const vocab = vocabOf('学习', '朋友', '图书馆', '喜欢');
  vocab.get('喜欢').known = true; // never scheduled for reading, but still tested by ear
  const cards = new Map(['学习', '朋友', '图书馆'].map((s) => reviewCard(`word:${wid(s)}`, 'word', wid(s), NOW + 99 * DAY)));
  const st = queueStats(listenBase({ vocab, cards }));
  assert.deepEqual(st.listen, { due: 0, new: 4, waiting: 0, passed: 0, total: 4 });
  assert.equal(st.sentencesUnlocked, 0);
  assert.equal(buildQueue(listenBase({ vocab, cards, settings: { ...base().settings, newListening: 1 } })).length, 1);
  assert.ok(buildQueue(listenBase({ vocab, cards })).every((c) => c.kind === 'listen' && c.cardId.startsWith('listen:')));
});

test('listening order: words that complete a readable sentence first, then HSK order', () => {
  const q = buildQueue(listenBase({ vocab: vocabOf('学习', '老师', '喜欢', '图书馆') }));
  // Only s2 (我喜欢图书馆) is readable: its two words lead, ahead of the other HSK 1 words.
  assert.deepEqual(q.map((c) => c.ref), ['喜欢', '图书馆', '学习', '老师'].map(wid));
  assert.equal(q[1].unlocks, 1);
});

test('sentences unlock only when their words have been passed by ear', () => {
  const vocab = vocabOf('喜欢', '图书馆');
  const ids = (cards, over) => buildQueue(base({ mode: 'sentences', vocab, cards: new Map(cards), ...over })).map((c) => c.ref);
  const reading = ['喜欢', '图书馆'].map((s) => reviewCard(`word:${wid(s)}`, 'word', wid(s), NOW + DAY));
  assert.deepEqual(ids(reading), []);
  assert.deepEqual(ids([...reading, ...heard('喜欢')]), []);
  assert.deepEqual(ids([...reading, ...heard('喜欢', '图书馆')]), ['s2']);
  const lapsed = heard('喜欢', '图书馆'); Object.assign(lapsed[0][1].state, { status: 'learning', lapseIvl: 2 });
  assert.deepEqual(ids(lapsed), ['s2'], 'a lapse does not lock it again');
  const suspendedClips = new Set([`c_${wid('图书馆')}`]);
  assert.deepEqual(ids(heard('喜欢'), { suspendedClips }), ['s2'], 'a word without a usable recording does not block it');
});

test('a word still being learned by reading is not tested by ear yet', () => {
  const card = reviewCard(`word:${wid('学习')}`, 'word', wid('学习'), NOW); card[1].state.status = 'learning';
  assert.deepEqual(buildQueue(listenBase({ vocab: vocabOf('学习', '朋友'), cards: new Map([card]) })).map((c) => c.ref), [wid('朋友')]);
});

test('unlockProgress counts unlocked sentences out of all, now and with other cards', () => {
  const input = base({ vocab: vocabOf('喜欢', '图书馆'), cards: new Map(heard('喜欢')) });
  const total = queueStats(input).sentencesTotal;
  assert.deepEqual(unlockProgress(input), { unlocked: 0, total });
  assert.deepEqual(unlockProgress(input, new Map(heard('喜欢', '图书馆'))), { unlocked: 1, total });
});

test('home totals: HSK words read out of the syllabus; words heard out of those read', () => {
  const read = (s) => reviewCard(`word:${wid(s)}`, 'word', wid(s), NOW + DAY);
  const cards = new Map([read('学习'), read('朋友'), ...heard('学习')]);
  const st = queueStats(listenBase({ vocab: vocabOf('学习', '朋友', '老师'), cards, hskLevels: new Map([['学习', 1], ['老师', 1], ['喜欢', 2]]) }));
  assert.deepEqual(st.hsk, { read: 1, total: 3, extra: 1, levels: [{ level: 1, read: 1, total: 2 }, { level: 2, read: 0, total: 1 }] }, '朋友 is outside this syllabus, 老师 not read yet');
  assert.deepEqual([st.listen.passed, st.listen.total], [1, 2]);
});

test('new words report their HSK levels, waiting or not', () => {
  const st = queueStats(base({ vocab: vocabOf('学习', '朋友') }));
  assert.deepEqual(st.words.newLevels, [1]);
});

// queue.test.mjs — session queue building (site/js/queue.js, PLAN §5.6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildQueue, queueStats, pickNewWords, ALWAYS_KNOWN, isKnownToken, isSentenceUnlocked, unlockProgress, lookupWord, firstHearing,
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
  mode: 'listen', words: WORDS, sentences: SENTS, cards: new Map(), nowMs: NOW,
  settings: { newWords: 15, newSentences: 10, threshold: 0, sessionSize: 20, dayStart: 4 },
  ...over,
});
const reviewCard = (cardId, kind, ref, due, extra = {}) => [cardId, {
  cardId, kind, ref, state: { ...newCardState(NOW), status: 'review', interval: 3, due, lastReview: NOW - 3 * DAY }, ...extra,
}];
/** Reading cards already passed, for the given words. */
const read = (...ss) => ss.map((s) => reviewCard(`word:${wid(s)}`, 'word', wid(s), NOW + 9 * DAY));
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
  assert.deepEqual(q.map((c) => c.cardId), [`listen:${wid('学习')}`, `listen:${wid('朋友')}`]);
  assert.deepEqual(q[0], { cardId: `listen:${wid('学习')}`, kind: 'listen', ref: wid('学习') });
});

test('traditional vocab entries resolve via the traditional fallback', () => {
  assert.equal(lookupWord(WORDS, '學習').s, '学习');
  const q = buildQueue(base({ vocab: vocabOf('學習') }));
  assert.deepEqual(q.map((c) => c.ref), [wid('学习')]);
});

test('listening skips words whose clips or cards are suspended', () => {
  const vocab = vocabOf('学习', '朋友');
  const suspendedClips = new Set([`c_${wid('学习')}`]);
  assert.deepEqual(buildQueue(base({ mode: 'listen', vocab, suspendedClips })).map((c) => c.ref), [wid('朋友')]);
  const cards = new Map([[`listen:${wid('朋友')}`, { cardId: `listen:${wid('朋友')}`, kind: 'listen', ref: wid('朋友'), state: newCardState(NOW), suspended: true }]]);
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

test('due words are sorted by due date and hold back new words until they are done', () => {
  const vocab = vocabOf('学习', '朋友', '老师', '我');
  const cards = new Map([
    reviewCard(`listen:${wid('老师')}`, 'listen', wid('老师'), NOW + 5 * MINUTE),
    reviewCard(`listen:${wid('我')}`, 'listen', wid('我'), NOW - DAY),
    reviewCard(`listen:${wid('学习')}`, 'listen', wid('学习'), NOW + 3 * DAY), // not due today
  ]);
  assert.deepEqual(buildQueue(base({ vocab, cards })).map((c) => c.ref), [wid('我'), wid('老师')]);
  assert.partialDeepStrictEqual(queueStats(base({ vocab, cards })).listen, { due: 2, new: 0, waiting: 1 });
  assert.equal(buildQueue(base({ vocab, cards, extra: true })).length, 2, '"extra" does not get around the reviews');
  for (const c of cards.values()) c.state.due = NOW + 3 * DAY;
  assert.partialDeepStrictEqual(queueStats(base({ vocab, cards })).listen, { due: 0, new: 1, waiting: 0 });
});

test('words known by sight have no daily limit; unknown words do, and extra ignores it', () => {
  const vocab = vocabOf('学习', '朋友', '老师', '我', '喜欢');
  const sight = read('学习', '朋友', '老师');
  const refs = (over, cards = sight) => buildQueue(base({ vocab, cards: new Map(cards), ...over })).map((c) => c.ref);
  const settings = { ...base().settings, newWords: 1 };
  assert.equal(refs({ settings }).length, 4, 'three known by sight and one not');
  assert.equal(refs({ settings: { ...settings, newWords: 0 } }).length, 3);
  const introduced = (s) => [`listen:${wid(s)}`, { cardId: `listen:${wid(s)}`, kind: 'listen', ref: wid(s), introducedAt: NOW - MINUTE,
    state: { ...newCardState(NOW), status: 'learning', due: NOW + 3 * DAY } }];
  assert.equal(refs({ settings }, [...sight, introduced('我')]).length, 3, 'the one unknown word of today is used up');
  assert.equal(refs({ settings }, [...sight, introduced('学习')]).length, 3, 'a word known by sight does not use it up');
  assert.equal(refs({ settings, extra: true }, [...sight, introduced('我')]).length, 4);
  // Refilling a session: what is queued already is not offered again, and counts towards the limit.
  const queued = refs({ settings }).map((r) => `listen:${r}`);
  assert.deepEqual(refs({ settings, exclude: new Set(queued.slice(1)) }), [queued[0].slice(7)]);
});

test('words known by sight do not wait for a learning step; unknown words do', () => {
  const vocab = vocabOf('学习', '朋友', '老师');
  const step = (due) => [`listen:${wid('朋友')}`, { cardId: `listen:${wid('朋友')}`, kind: 'listen', ref: wid('朋友'),
    state: { ...newCardState(NOW), status: 'learning', step: 1, due } }];
  const refs = (due) => buildQueue(base({ vocab, cards: new Map([...read('学习', '朋友'), step(due)]) })).map((c) => c.ref);
  assert.deepEqual(refs(NOW + 9 * MINUTE), [wid('学习'), wid('朋友')], 'not ready yet: after the words known by sight');
  assert.deepEqual(refs(NOW - 1), [wid('朋友'), wid('学习')], 'ready: first');
});

test('session size caps the queue; exclude drops cards', () => {
  const vocab = vocabOf('学习', '朋友', '老师', '我');
  assert.equal(buildQueue(base({ vocab, settings: { ...base().settings, sessionSize: 2 } })).length, 2);
  const q = buildQueue(base({ vocab, exclude: new Set([`listen:${wid('学习')}`]) }));
  assert.equal(q.length, 3);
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

test('new words to read: each HSK level is finished before the next, sentence or not', () => {
  const hskLevels = new Map([...LEVELS, ['她们', 1], ['喜欢', 1], ['雪', 1], ['冰箱', 3]]); // 喜欢 is in the vocab already
  assert.deepEqual(pick({ hskLevels }).map((x) => [hskLevels.get(x.s), x.s, x.unlocks]), [
    [1, '学生', 1], [1, '她们', 0], [1, '雪', 0], // no level 2 word before these, though 飞机 unlocks two sentences
    [2, '飞机', 2], [2, '图书馆', 1], [2, '火车', 0], [3, '冰箱', 0], [4, '经济', 1]]);
  assert.deepEqual(pick({ hskLevels, eligible: (s) => s === '冰箱' }).map((x) => x.s), ['冰箱']);
});

test('order of new words: known by sight, then the syllabus level by level; reviews come first', () => {
  const clip = (s) => [{ id: `c_${wid(s)}`, file: 'x.mp3' }];
  const lookup = (s) => (LEVELS.has(s) ? { id: wid(s), s, t: s, p: 'x1', d: [], clips: s === '火车' ? [] : clip(s) } : undefined);
  const vocab = vocabOf('喜欢', '学习', '好');
  const cards = new Map(read('喜欢', '学习'));
  const input = base({ sentences: LOCKED, vocab, cards, lookup, hskLevels: LEVELS, settings: { ...base().settings, newWords: 3 } });
  assert.deepEqual(buildQueue(input).map((c) => [c.ref, c.add]), [
    [wid('喜欢'), undefined], [wid('学习'), undefined],
    [wid('学生'), { s: '学生', p: 'x1' }], [wid('飞机'), { s: '飞机', p: 'x1' }], [wid('图书馆'), { s: '图书馆', t: '圖書館' }]]);
  const all = buildQueue({ ...input, settings: { ...input.settings, newWords: 9 } }).map((c) => c.ref);
  assert.equal(all.at(-1), wid('经济'));
  assert.ok(!all.includes(wid('火车')), 'a word without a recording cannot be tested by ear');
  cards.set(...reviewCard(`listen:${wid('学习')}`, 'listen', wid('学习'), NOW - DAY));
  assert.deepEqual(buildQueue(input).map((c) => c.ref), [wid('学习'), wid('喜欢')], 'no unknown word while one is due');
  assert.partialDeepStrictEqual(queueStats(input).listen, { due: 1, new: 1, waiting: 3 });
});

test('words known well by sight are trusted in sentences until missed; weak ones are not', () => {
  const vocab = vocabOf('喜欢', '图书馆');
  const by = (days, ...more) => new Map([...read('喜欢', '图书馆').map(([id, c]) => [id, { ...c, state: { ...c.state, interval: days } }]), ...more]);
  const unlocked = (cards) => queueStats(base({ vocab, cards })).sentencesUnlocked;
  assert.equal(unlocked(by(5)), 0);
  assert.equal(unlocked(by(90)), 1);
  assert.deepEqual(queueStats(base({ vocab, cards: by(90) })).listen.passed, 0, 'but they do not count as passed by ear');
  const missed = [`listen:${wid('喜欢')}`, { cardId: `listen:${wid('喜欢')}`, kind: 'listen', ref: wid('喜欢'), state: { ...newCardState(NOW), status: 'learning', due: NOW } }];
  assert.equal(unlocked(by(90, missed)), 0);
});

test('words known by sight: the likely misses now, the rest on their date by sight', () => {
  const days = { 学习: 90, 朋友: 90, 老师: 90, 喜欢: 5 };
  const due = { 学习: NOW + 40 * DAY, 朋友: NOW + 40 * DAY, 老师: NOW + 60e3, 喜欢: NOW + 3 * DAY };
  const cards = new Map(Object.keys(days).map((s) => { const [id, c] = read(s)[0]; return [id, { ...c, state: { ...c.state, interval: days[s], due: due[s] } }]; }));
  const p = { 学习: 0.02, 朋友: 0.3, 老师: 0.03, 喜欢: 0.05 };
  const input = base({ vocab: vocabOf(...Object.keys(days)), cards, ear: { risk: (ref) => p[Object.keys(p).find((s) => wid(s) === ref)], since: NOW - DAY } });
  assert.deepEqual(buildQueue(input).map((c) => c.ref), ['朋友', '喜欢', '老师'].map(wid), 'likely miss, weak by sight, due by sight');
  assert.equal(queueStats(input).listen.later, 1);
});

test('dates by sight that had passed already are spread out, not piled up', () => {
  const card = { state: { due: NOW - 30 * DAY } };
  const at = Array.from({ length: 200 }, (_, i) => (firstHearing(`w_${i.toString(16)}`, 100, card, NOW) - NOW) / DAY);
  assert.ok(at.every((d) => d >= 0 && d <= 50));
  for (const from of [0, 10, 20, 30, 40]) assert.ok(at.filter((d) => d >= from && d < from + 10).length > 20, `${from}+`);
  assert.equal(firstHearing('w_1', 100, { state: { due: NOW + DAY } }, NOW), NOW + DAY);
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

test('unlockProgress counts unlocked sentences out of all, now and with other cards', () => {
  const input = base({ vocab: vocabOf('喜欢', '图书馆'), cards: new Map(heard('喜欢')) });
  const total = queueStats(input).sentencesTotal;
  assert.deepEqual(unlockProgress(input), { unlocked: 0, total });
  assert.deepEqual(unlockProgress(input, new Map(heard('喜欢', '图书馆'))), { unlocked: 1, total });
});

test('progress by level: passed by ear, by sight only, out of the syllabus; extra words are level 0', () => {
  const cards = new Map([...read('学习', '朋友', '喜欢'), ...heard('学习')]);
  const hskLevels = new Map([['学习', 1], ['老师', 1], ['喜欢', 2]]);
  const { words } = queueStats(base({ vocab: vocabOf('学习', '朋友', '老师', '喜欢'), cards, hskLevels }));
  assert.deepEqual(words, { ear: 1, sight: 2, total: 4, levels: [
    { level: 0, ear: 0, sight: 1, total: 1 }, // 朋友 is outside this syllabus
    { level: 1, ear: 1, sight: 0, total: 2 }, { level: 2, ear: 0, sight: 1, total: 1 }] });
});

// ---- Sentences that make sense on their own come first -------------------------------------------

test('new sentences: the ones that stand alone come first, whatever else is due for practice', () => {
  const vocab = vocabOf('喜欢', '图书馆', '朋友');
  const input = base({ mode: 'sentences', vocab, cards: new Map(heard('喜欢', '图书馆', '朋友')) });
  const order = (ctx) => buildQueue({ ...input, sentences: input.sentences.map((s) => ({ ...s, ctx: ctx[s.id] })) }).map((c) => c.ref);
  assert.deepEqual(order({ s2: 1, s3: 4 }), ['s2', 's3']);
  assert.deepEqual(order({ s2: 5, s3: 2 }), ['s3', 's2'], 'none is left out');
});


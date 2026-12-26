// progress.test.mjs — one-time import of the old word progress (site/js/progress.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { planProgress } from '../../site/js/progress.js';
import { DataBundle } from '../../site/js/data.js';
import { queueStats, buildQueue } from '../../site/js/queue.js';
import { DAY, isDue } from '../../site/js/scheduler.js';

const NOW = Date.UTC(2026, 11, 22, 12);
const id = (s) => `w_${s}`;
const progress = { words: [
  { s: '便宜', interval: 10, due: NOW - DAY },
  { s: '笔', t: '筆', interval: 150, due: NOW + 40 * DAY },
  { s: '两', known: 1 },
  { s: '海伦', blocked: 1 },
] };

test('schedules carry over: due words are due, others keep their date, known words get no card', () => {
  const { vocab, cards } = planProgress(progress, new Map(), new Map(), id, NOW);
  assert.deepEqual(vocab.map((v) => [v.s, !!v.known]), [['便宜', false], ['笔', false], ['两', true], ['海伦', false]]);
  assert.deepEqual(cards.map((c) => c.cardId), ['word:w_便宜', 'word:w_笔', 'word:w_海伦']);
  assert.equal(isDue(cards[0].state, NOW), true);
  assert.equal(cards[0].state.lastReview, NOW - 11 * DAY);
  assert.equal(isDue(cards[1].state, NOW), false);
  assert.equal(cards[2].suspended, true);
});

test('a card reviewed more recently in the app is left alone; an older one is replaced', () => {
  const card = (lastReview) => new Map([['word:w_便宜', { cardId: 'word:w_便宜', kind: 'word', ref: 'w_便宜', state: { status: 'review', lastReview, due: NOW, interval: 1 } }]]);
  const vocab = new Map([['便宜', { s: '便宜', source: 'import' }]]);
  const has = (cards) => planProgress(progress, vocab, cards, id, NOW).cards.some((c) => c.ref === 'w_便宜');
  assert.equal(has(card(NOW - 2 * DAY)), false);
  assert.equal(has(card(NOW - 60 * DAY)), true);
  assert.equal(planProgress(progress, vocab, new Map(), id, NOW).vocab.some((v) => v.s === '便宜'), false);
});

const DATA = new URL('../../site/data/', import.meta.url);
test('real data: every carried-over word is studyable, and is heard before any new word', { skip: !existsSync(new URL('user/progress.json', DATA)) }, () => {
  const load = (f) => JSON.parse(readFileSync(new URL(f, DATA), 'utf8'));
  const data = new DataBundle(load('manifest.json'), load('words.json'), load('sentences.json'), './data/', load('dict.json'), load('hsk.json'));
  const real = load('user/progress.json');
  const at = Date.parse(real.exportedAt) + 3600e3;
  const plan = planProgress(real, new Map(), new Map(), (s, t) => data.wordId(s, t), at);
  for (const c of plan.cards) {
    const w = data.wordById(c.ref);
    assert.ok(w && w.p && (w.d.length || c.suspended), `${c.ref} has a reading and a definition`);
  }
  const cards = new Map(plan.cards.map((c) => [c.cardId, c]));
  const input = { vocab: new Map(plan.vocab.map((v) => [v.s, v])), cards, words: data.words, sentences: data.sentences,
    lookup: (s, t) => data.lookup(s, t), hskLevels: data.hskLevels, nowMs: at, settings: {} };
  const { listen, words, sentencesUnlocked } = queueStats(input);
  const read = plan.vocab.filter((v) => v.known || cards.get(`word:${data.wordId(v.s, v.t)}`)?.state.status === 'review').length;
  assert.ok(read > 700);
  assert.deepEqual([words.ear, words.sight, listen.passed], [0, read, 0], 'known by sight, nothing by ear yet');
  assert.ok(sentencesUnlocked > 0, 'words known well by sight are trusted in sentences');
  assert.partialDeepStrictEqual(listen, { due: 0, new: input.vocab.size + 8 - (input.vocab.size - read), waiting: 0 });
  // Every word known by sight comes before any other; after them, HSK 1.
  const q = buildQueue({ ...input, mode: 'listen', settings: { newWords: 8, sessionSize: 2000 } });
  assert.equal(q.filter((c) => !c.add).length, input.vocab.size, 'all of them have a recording');
  assert.ok(q.slice(0, read).every((c) => !c.add));
  const added = q.filter((c) => c.add);
  assert.ok(added.length >= 7 && added.every((c) => data.hskLevels.get(c.add.s) === 1), 'then HSK 1');
});

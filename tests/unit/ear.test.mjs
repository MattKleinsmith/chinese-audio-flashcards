// ear.test.mjs — which words known by sight are likely to be misheard (site/js/ear.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSyllable, soundKey, features, fit, risk, attempts, hardSounds, replanHeard } from '../../site/js/ear.js';
import { gradeCard, newCardState, previewIntervals, DAY, MINUTE } from '../../site/js/scheduler.js';

const NOW = Date.UTC(2026, 11, 26, 12);

test('syllables split into initial, final and tone; near-identical words share a key', () => {
  assert.deepEqual(parseSyllable('zhang1'), { initial: 'zh', final: 'ang', tone: 1 });
  assert.deepEqual(parseSyllable('er2'), { initial: '', final: 'er', tone: 2 });
  assert.deepEqual(parseSyllable('nu:3'), { initial: 'n', final: 'v', tone: 3 });
  assert.equal(parseSyllable('qu4').final, 'v');
  assert.equal(soundKey('jin1 tian1'), soundKey('qing2 tian1'));
  assert.notEqual(soundKey('jin1 tian1'), soundKey('jin1 nian2'));
  assert.equal(soundKey('hai2 r5'), soundKey('hai2'), 'the r of 儿 is not a syllable');
});

test('before any review: short, similar-sounding, weakly known words are the risky ones', () => {
  const m = fit([]);
  assert.ok(risk(m, features('jing1', 40, 12)) > 0.2);
  assert.ok(risk(m, features('yin1 yue4 hui4', 250, 0)) < 0.05);
  assert.ok(risk(m, features('mo4', 20, 3)) > risk(m, features('mo4', 300, 3)));
});

test('it learns the sounds that are missed, and calms down when nothing is', () => {
  const words = ['ting1', 'tian1', 'ta1', 'ma1', 'li3', 'mei2', 'hua4', 'lou2'];
  const x = (p) => features(p, 100, 4);
  const samples = Array.from({ length: 64 }, (_, i) => ({ x: x(words[i % 8]), y: i % 8 < 3 && i % 16 < 8 ? 1 : 0 }));
  const m = fit(samples);
  assert.ok(risk(m, x('tou2')) > 2 * risk(m, x('mao1')), 'an untested word with t is suspected');
  assert.equal(hardSounds(m, samples)[0].sound, 't-');
  assert.deepEqual([hardSounds(m, samples)[0].missed, hardSounds(m, samples)[0].tried], [12, 24]);
  const calm = fit(samples.map((s) => ({ ...s, y: 0 })));
  for (const p of words) assert.ok(risk(calm, x(p)) < risk(fit([]), x(p)));
});

test('the log counts one answer per sitting, for words known by sight', () => {
  const r = (ref, grade, ts) => ({ cardId: `listen:${ref}`, grade, ts });
  const log = [r('a', 'good', NOW + 5), r('a', 'again', NOW), r('b', 'hard', NOW), r('b', 'easy', NOW + 2 * DAY), r('c', 'again', NOW), r('a', 'bad-audio', NOW - 9),
    { cardId: 'sentence:a', grade: 'again', ts: NOW }];
  assert.deepEqual(attempts(log, (ref) => (ref === 'c' ? null : ref)).map((s) => [s.ref, s.y]), [['a', 1], ['b', 0.5], ['b', 0]]);
});

test('the first hearing of a word known by sight starts from its interval by sight; a miss does not', () => {
  const g = (grade, sight) => gradeCard(newCardState(NOW), grade, NOW, () => 0.5, sight);
  assert.deepEqual(['easy', 'good', 'hard'].map((x) => [g(x, 150).status, g(x, 150).interval]), [['review', 150], ['review', 75], ['review', 15]]);
  assert.deepEqual(['easy', 'good', 'hard'].map((x) => g(x, 3).interval), [4, 2, 1]);
  assert.deepEqual([g('again', 150).status, g('again', 150).interval * DAY], ['learning', MINUTE]);
  assert.deepEqual(previewIntervals(newCardState(NOW), NOW, 150), { again: '1m', hard: '15d', good: '2.5mo', easy: '5mo' });
  assert.equal(g('good', 0).status, 'learning', 'an unknown word is learned step by step');
  const missed = g('again', 150);
  assert.equal(gradeCard(missed, 'good', NOW, () => 0.5, 150).status, 'learning', 'only the very first answer uses it');
});

test('replays: the more a word is played again, the sooner it comes back and the riskier its sounds', () => {
  const days = (n, grade = 'easy') => gradeCard(newCardState(NOW), grade, NOW, () => 0.5, 150, n).interval;
  assert.deepEqual([0, 1, 2, 3, 20].map((n) => days(n)), [150, 105, 73, 51, 1]);
  assert.equal(days(5, 'again') * DAY, MINUTE, 'learning steps stay as they are');
  assert.equal(previewIntervals(newCardState(NOW), NOW, 150, 2).easy, '2.4mo');
  const r = (ref, replays, grade = 'good') => ({ cardId: `listen:${ref}`, grade, ts: NOW, replays });
  assert.deepEqual(attempts([r('a', 0), r('b', 1), r('c', 9), r('d', 1, 'again')], (ref) => ref).map((s) => s.y), [0, 0.2, 0.6, 1]);
});

test('words heard before this get the date they would have now, unless missed', () => {
  const card = (ref, over = {}) => ({ cardId: `listen:${ref}`, kind: 'listen', ref, state: { ...newCardState(NOW), status: 'review', interval: 4, due: NOW + 4 * DAY, reps: 2 }, ...over });
  const r = (ref, grade, ts = NOW) => ({ cardId: `listen:${ref}`, grade, ts });
  const cards = [card('easy'), card('good', { state: { ...newCardState(NOW), status: 'learning', step: 1, due: NOW + 10 * MINUTE, reps: 1 } }), card('missed'), card('new'), card('off', { suspended: true }), card('weak')];
  const log = [r('easy', 'good', NOW - DAY), r('easy', 'easy'), r('good', 'good'), r('missed', 'again'), r('missed', 'easy'), r('new', 'easy'), r('off', 'easy'), r('weak', 'easy')];
  const out = replanHeard(cards, log, (ref) => ({ new: 0, weak: 2 })[ref] ?? 120);
  assert.deepEqual(out.map((c) => [c.ref, c.state.status, Math.round((c.state.due - NOW) / DAY), c.state.reps]), [['easy', 'review', 120, 2], ['good', 'review', 60, 1]]);
});

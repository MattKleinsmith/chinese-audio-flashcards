// sandhi.test.mjs — tones that change in speech (site/js/sandhi.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spokenWord, spokenSentence } from '../../site/js/sandhi.js';

const isWord = (s) => ['展览', '老虎'].includes(s);
const say = (w, p) => spokenWord(w, p, isWord).map((x) => (x.said ? `${x.p}>${x.said}` : x.p)).join(' ');

test('不: bú before a 4th tone, neutral in A不A, otherwise unchanged', () => {
  assert.equal(say('不用', 'bu4 yong4'), 'bu4>bu2 yong4');
  assert.equal(say('不好意思', 'bu4 hao3 yi4 si5'), 'bu4 hao3 yi4 si5');
  assert.equal(say('是不是', 'shi4 bu4 shi4'), 'shi4 bu4>bu5 shi4');
  assert.equal(say('对不起', 'dui4 bu5 qi3'), 'dui4 bu5 qi3');
  assert.equal(say('不', 'bu4'), 'bu4');
});

test('一: yí before a 4th tone or 个, yì before the others, unchanged in numbers and word-finally', () => {
  assert.equal(say('一定', 'yi1 ding4'), 'yi1>yi2 ding4');
  assert.equal(say('一个', 'yi1 ge5'), 'yi1>yi2 ge5');
  assert.equal(say('一起', 'yi1 qi3'), 'yi1>yi4 qi3');
  assert.equal(say('一千', 'yi1 qian1'), 'yi1>yi4 qian1');
  assert.equal(say('看一看', 'kan4 yi1 kan4'), 'kan4 yi1>yi5 kan4');
  for (const [w, p] of [['第一', 'di4 yi1'], ['统一', 'tong3 yi1'], ['十一月', 'shi2 yi1 yue4'], ['一月', 'yi1 yue4']]) assert.equal(say(w, p), p);
});

test('3rd + 3rd: the first becomes a 2nd tone; three-syllable words follow their grouping', () => {
  assert.equal(say('可以', 'ke3 yi3'), 'ke3>ke2 yi3');
  assert.equal(say('展览馆', 'zhan3 lan3 guan3'), 'zhan3>zhan2 lan3>lan2 guan3');
  assert.equal(say('小老虎', 'xiao3 lao3 hu3'), 'xiao3 lao3>lao2 hu3');
  assert.equal(say('姐姐', 'jie3 jie5'), 'jie3 jie5');
});

test('mismatched lengths are left alone', () => {
  assert.deepEqual(spokenWord('可以', 'ke3'), [{ p: 'ke3', said: null }]);
});

test('sentences report what the transcript says against the dictionary tone', () => {
  const s = { chars: [...'我也不用可以没'], cp: ['wo2', 'ye3', 'bu2', 'yong4', 'ke3', 'yi3', 'mei2'], tokens: [[0, 1], [1, 2], [2, 4], [4, 6], [6, 7]] };
  const dict = { 我: ['wo3'], 也: ['ye3'], 不用: ['bu4 yong4'], 可以: ['ke3 yi3'], 没: ['mei2'] };
  assert.deepEqual(spokenSentence(s, (w) => dict[w] || []).map((x) => (x.said ? `${x.p}>${x.said}` : x.p)),
    ['wo3>wo2', 'ye3', 'bu4>bu2', 'yong4', 'ke3', 'yi3', 'mei2']);
});

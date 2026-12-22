// sandhi.js — tones that change in speech (pure; no DOM). Unit-tested in tests/unit/sandhi.test.mjs.
//
// Dictionaries write the citation tone; speech replaces it in three regular cases:
//   不  bù → bú before a 4th tone (不用); neutral in A不A (是不是)
//   一  yī → yí before a 4th tone or 个, yì before 1st/2nd/3rd; neutral in A一A (看一看).
//       Unchanged as a number or ordinal (第一, 十一, 一月) and at the end of a word (统一)
//   3rd + 3rd  the first becomes a 2nd tone (可以 kě yǐ → ké yǐ)
//
// Words follow these rules (spokenWord). Sentences do not need them: their pinyin was transcribed
// from the recording, so spokenSentence compares it with the citation tones instead and reports
// what this speaker really said.
//
// Both return one { p, said } per syllable: citation form, and the spoken form or null if equal.

import { toneOf } from './pinyin.js';

const DIGIT = /[零〇一二三四五六七八九十两]/;
const NUMERAL = /[零〇一二三四五六七八九十两百千万亿]/;
const withTone = (syl, tone) => String(syl).replace(/[0-5]?$/, String(tone));

/**
 * For each syllable of a word, whether it leads a two-syllable unit: 4 = 2+2, 3 = 2+1 or 1+2.
 * In a run of 3rd tones that decides which ones change (展览|馆 but 小|老虎).
 */
function leads(chars, isWord) {
  const n = chars.length;
  if (n === 4) return [true, false, true, false];
  if (n === 3) return isWord(chars[0] + chars[1]) && !isWord(chars[1] + chars[2]) ? [true, false, false] : [false, true, false];
  return chars.map((_, i) => n === 2 && i === 0);
}

/** Spoken tones of a word, by rule. `isWord(s)` helps to split three-syllable words. */
export function spokenWord(word, pinyin, isWord = () => false) {
  const chars = [...String(word || '')];
  const syls = String(pinyin || '').trim().split(/\s+/).filter(Boolean);
  const out = syls.map((p) => ({ p, said: null }));
  if (chars.length !== syls.length) return out;
  const tone = syls.map(toneOf);
  const lead = leads(chars, isWord);
  for (let i = 0; i < chars.length - 1; i++) {
    const c = chars[i]; const prev = chars[i - 1]; const next = chars[i + 1];
    let to = null;
    if (c === '不' && tone[i] === 4) {
      if (prev && prev === next) to = 5;
      else if (tone[i + 1] === 4 && next !== '不') to = 2;
    } else if (c === '一' && tone[i] === 1) {
      const number = /[月号日]/.test(next) || DIGIT.test(next) || (prev && (prev === '第' || NUMERAL.test(prev)));
      if (number) to = null;
      else if (prev && prev === next) to = 5;
      else if (tone[i + 1] === 4 || next === '个') to = 2;
      else if (tone[i + 1] <= 3) to = 4;
    } else if (tone[i] === 3 && tone[i + 1] === 3 && (lead[i] || tone[i + 2] !== 3)) to = 2;
    if (to) out[i].said = withTone(syls[i], to);
  }
  return out;
}

/** Spoken tones of a sentence, from its transcript. `readings(word)` → dictionary pinyin strings. */
export function spokenSentence(sentence, readings) {
  const { chars, cp, tokens } = sentence;
  const out = cp.map((p) => ({ p, said: null }));
  const changed = (i, citation) => { if (cp[i] !== citation) out[i] = { p: citation, said: cp[i] }; };
  for (const [a, b] of tokens) {
    const dict = readings(chars.slice(a, b).join('')).map((r) => r.split(/\s+/)).filter((r) => r.length === b - a);
    for (let i = a; i < b; i++) {
      if (chars[i] === '不' && /^bu[25]$/.test(cp[i])) changed(i, 'bu4');
      else if (chars[i] === '一' && /^yi[245]$/.test(cp[i])) changed(i, 'yi1');
      else if (toneOf(cp[i]) === 2) {
        const third = withTone(cp[i], 3);
        const listed = dict.map((r) => r[i - a].toLowerCase());
        if (listed.includes(third.toLowerCase()) && !listed.includes(cp[i].toLowerCase())) changed(i, third);
      }
    }
  }
  return out;
}

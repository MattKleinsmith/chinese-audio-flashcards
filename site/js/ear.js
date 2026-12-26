// ear.js — which words known by sight are likely to be misheard (pure; no DOM, no storage).
// Unit-tested in tests/unit/ear.test.mjs.
//
// Most words known by sight are also understood by ear, so testing them all wastes time; but a few are
// misheard, usually because of a sound (-n / -ng, j / q, t …). A small logistic regression estimates
// the chance of a miss from a word's sounds, its length, how many words sound nearly the same, and how
// well it is known by sight. It starts from the priors below (what English speakers tend to confuse)
// and is refitted from the review log, so it moves towards the sounds this listener really misses.

import { gradeCard, DAY } from './scheduler.js';

const INITIALS = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])?(.*)$/;
/** 'ting2' → { initial: 't', final: 'ing', tone: 2 }; '' for no initial. */
export function parseSyllable(p) {
  const [, body = '', tone = '5'] = /^(.*?)([1-5])?$/.exec(String(p).toLowerCase().replace('u:', 'v'));
  const [, initial = '', final] = INITIALS.exec(body);
  return { initial, final: /^[jqxy]$/.test(initial) ? final.replace(/^u/, 'v') : final, tone: Number(tone) };
}
const syllables = (p) => String(p || '').trim().split(/\s+/).filter((x) => x && !/^r[1-5]?$/.test(x)).map(parseSyllable);

// Sounds that are easily taken for one another count as the same here.
const LIKE = {};
['j q zh ch z c d t', 'x sh s', 'b p', 'g k h', 'n l r'].forEach((g, i) => g.split(' ').forEach((s) => { LIKE[s] = i; }));
/** Words with the same key sound nearly the same, tones aside. */
export const soundKey = (p) => syllables(p).map((s) => `${LIKE[s.initial] ?? s.initial}${s.final.replace(/ng$/, 'n')}`).join(' ');

const SIBILANT = new Set(['j', 'q', 'x', 'zh', 'ch', 'sh', 'z', 'c', 's']);
const STOP = new Set(['b', 'p', 'd', 't', 'g', 'k']);
// Starting weights (log-odds); every single sound starts at 0.
const PRIOR = { one: 0.6, long: -0.7, nasal: 0.5, sibilant: 0.5, stop: 0.2, alike: 0.25, strength: -0.35 };
const PRIOR_BIAS = -3.1; // together with the weights: about 1 word in 10 is missed
const SD = 0.6; const SD_BIAS = 0.7;

/** Features of a word: [[name, value]]. `interval` = days between reviews by sight, `alike` = words that sound nearly the same. */
export function features(p, interval, alike) {
  const syl = syllables(p);
  const f = new Map();
  if (syl.length === 1) f.set('one', 1);
  if (syl.length > 2) f.set('long', 1);
  if (syl.some((s) => /ng?$/.test(s.final))) f.set('nasal', 1);
  if (syl.some((s) => SIBILANT.has(s.initial))) f.set('sibilant', 1);
  if (syl.some((s) => STOP.has(s.initial))) f.set('stop', 1);
  f.set('alike', Math.log2(1 + alike));
  f.set('strength', Math.max(-2.5, Math.min(2.5, Math.log2(Math.max(1, interval) / 60))));
  for (const s of syl) {
    if (s.initial) f.set(`${s.initial}-`, 1);
    f.set(`-${s.final}`, 1);
    if (s.tone < 5) f.set(`tone ${s.tone}`, 1);
  }
  return [...f];
}

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/**
 * Fit the weights: samples [{ x: features(), y: 0 heard … 1 missed }] → { bias, w: Map }.
 * Maximum a posteriori by coordinate-wise Newton steps; a few hundred reviews take milliseconds.
 */
export function fit(samples) {
  const w = new Map(Object.entries(PRIOR));
  let bias = PRIOR_BIAS;
  const by = new Map(); // feature → [[sample index, value]]
  samples.forEach(({ x }, i) => { for (const [k, v] of x) if (v) (by.get(k) || by.set(k, []).get(k)).push([i, v]); });
  const z = samples.map(({ x }) => x.reduce((sum, [k, v]) => sum + v * (w.get(k) || 0), bias));
  const step = (rows, cur, prior, sd) => {
    let g = (cur - prior) / sd ** 2; let hess = 1 / sd ** 2;
    for (const [i, v] of rows) { const p = sigmoid(z[i]); g += v * (p - samples[i].y); hess += v * v * Math.max(0.02, p * (1 - p)); }
    const d = Math.max(-1, Math.min(1, -g / hess));
    for (const [i, v] of rows) z[i] += d * v;
    return cur + d;
  };
  const all = samples.map((_, i) => [i, 1]);
  for (let round = 0; samples.length && round < 25; round++) {
    bias = step(all, bias, PRIOR_BIAS, SD_BIAS);
    for (const [k, rows] of by) w.set(k, step(rows, w.get(k) || 0, PRIOR[k] || 0, SD));
  }
  return { bias, w };
}

/** Chance (0–1) of mishearing a word with these features. */
export const risk = (model, x) => sigmoid(x.reduce((sum, [k, v]) => sum + v * (model.w.get(k) || 0), model.bias));

const NEW_ATTEMPT = DAY / 2; // repeats within a session say little about the ear
const MISSED = { again: 1, hard: 0.5, good: 0, easy: 0 };

/**
 * The first answer of each sitting, from the review log: [{ ref, x, y }], oldest first.
 * `featuresOf(ref)` gives a word's features, or null for a word that is not known by sight (missing it
 * may just mean not knowing it).
 */
export function attempts(reviews, featuresOf) {
  const last = new Map(); const out = [];
  for (const r of [...reviews].sort((a, b) => a.ts - b.ts)) {
    if (!r.cardId?.startsWith('listen:') || !(r.grade in MISSED)) continue;
    const prev = last.get(r.cardId);
    last.set(r.cardId, r.ts);
    if (prev !== undefined && r.ts - prev < NEW_ATTEMPT) continue;
    const ref = r.cardId.slice('listen:'.length);
    const x = featuresOf(ref);
    if (x) out.push({ ref, x, y: Math.max(MISSED[r.grade], Math.min(0.6, 0.2 * (r.replays || 0))) }); // replays: heard with effort
  }
  return out;
}

/** Single sounds that this listener misses more than expected, worst first: [{ sound, missed, tried, weight }]. */
export function hardSounds(model, samples, { max = 6, minTried = 4 } = {}) {
  const n = new Map();
  for (const { x, y } of samples) {
    for (const [k] of x) {
      if (k in PRIOR) continue;
      const c = n.get(k) || n.set(k, { sound: k, missed: 0, tried: 0, weight: model.w.get(k) || 0 }).get(k);
      c.tried++; if (y >= 0.5) c.missed++;
    }
  }
  return [...n.values()].filter((c) => c.tried >= minTried && c.missed >= 2 && c.weight > 0.1)
    .sort((a, b) => b.weight - a.weight).slice(0, max);
}

/**
 * Words already heard before the first hearing took sight into account: those never missed get the date
 * they would have now. Pure; returns the changed cards.
 */
export function replanHeard(cards, reviews, sightOf) {
  const log = new Map();
  for (const r of reviews) if (r.grade in MISSED) (log.get(r.cardId) || log.set(r.cardId, []).get(r.cardId)).push(r);
  const out = [];
  for (const card of cards) {
    const mine = log.get(card.cardId);
    const sight = card.kind === 'listen' && mine && !card.suspended ? sightOf(card.ref) : 0;
    if (!sight || mine.some((r) => r.grade === 'again')) continue;
    const best = ['easy', 'good', 'hard'].find((g) => mine.some((r) => r.grade === g));
    const ts = Math.max(...mine.map((r) => r.ts));
    const state = { ...gradeCard(null, best, ts, () => 0.5, sight), reps: card.state.reps };
    if (state.due > card.state.due) out.push({ ...card, state });
  }
  return out;
}

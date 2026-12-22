// data.js — loads the audio bundle (manifest.json, words.json, sentences.json; PLAN §4) and
// builds in-memory indexes. Clip URLs are (manifest.baseUrl || <data dir>) + clip.file, where
// clip.file is relative to the data dir (e.g. "clips/words/c_acmn_5b66_4e60.mp3").

import { lookupWord } from './queue.js';

export const DATA_DIR = './data/';

async function fetchJSON(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

const validWord = (w) => w && typeof w.id === 'string' && typeof w.s === 'string' && Array.isArray(w.clips);
const validSentence = (s) => s && typeof s.id === 'string' && Array.isArray(s.chars) && Array.isArray(s.tokens) && s.clip && s.clip.file;

/** "图书" → "w_56fe_4e66" (same ids as the pipeline). */
const idOf = (s) => `w_${[...s].map((c) => c.codePointAt(0).toString(16)).join('_')}`;

/** The loaded bundle plus lookup helpers. */
export class DataBundle {
  constructor(manifest, words, sentences, dataDir = DATA_DIR, dict = null, hsk = null) {
    this.manifest = manifest;
    this.dataDir = dataDir;
    // dict.json: CC-CEDICT readings for words WITHOUT audio (sentence tokens, characters, HSK
    // words lacking a clip, imported progress). { simplified: { t?, p, d?, w? } }; w is the
    // display form when it is not plain Han (如果…的话).
    this.dict = dict && typeof dict === 'object' ? dict : {};
    this.skipped = 0;
    this.words = [];
    for (const w of words || []) { if (validWord(w)) this.words.push(w); else this.skipped++; }
    this.sentences = [];
    for (const s of sentences || []) { if (validSentence(s)) this.sentences.push(s); else this.skipped++; }
    // hsk.json: { levels: { "1": [words], … "7": [levels 7–9] } }, the current syllabus. When
    // present it replaces the (HSK 2.0) levels stored in words.json.
    this.hskLevels = new Map();
    if (hsk && hsk.levels) {
      for (const [n, list] of Object.entries(hsk.levels)) for (const s of list) this.hskLevels.set(s, Number(n));
      for (const w of this.words) w.hsk = this.hskLevels.get(w.s) || 0;
    } else {
      for (const w of this.words) if (w.hsk) this.hskLevels.set(w.s, w.hsk);
    }
    this.wordsById = new Map(this.words.map((w) => [w.id, w]));
    this.sentencesById = new Map(this.sentences.map((s) => [s.id, s]));
    this.hskCounts = {};
    for (const w of this.words) if (w.hsk) this.hskCounts[w.hsk] = (this.hskCounts[w.hsk] || 0) + 1;
    const base = manifest && manifest.baseUrl ? manifest.baseUrl : dataDir;
    this.clipBase = base.endsWith('/') ? base : base + '/';
  }

  /**
   * Best available entry for a word: words.json (has audio) → dict.json (no audio) → composed
   * from single characters (pinyin joined, per-character glosses). Returns undefined only when
   * not even the characters are known. Shape: { id, s, t, p, d, hsk, clips, w?, source?: 'dict'|'chars', charGlosses? }.
   */
  lookup(s, t) {
    const w = lookupWord(this.words, s, t);
    if (w) return w;
    const e = this.dict[s] || (t && this.dict[t]);
    const base = { id: idOf(s), s, hsk: this.hskLevels.get(s) || 0, clips: [] };
    if (e) return { ...base, t: e.t || s, p: e.p || '', d: e.d || [], ...(e.w ? { w: e.w } : {}), source: 'dict' };
    const chars = [...(s || '')];
    if (chars.length < 2) return undefined;
    const parts = chars.map((c) => lookupWord(this.words, c) || this.dict[c]);
    if (parts.some((x) => !x)) return undefined;
    return {
      ...base, t: chars.map((c, i) => (parts[i].t && parts[i].t !== c ? parts[i].t : c)).join(''),
      p: parts.map((x) => x.p || '').join(' ').trim(), d: [], source: 'chars',
      charGlosses: chars.map((c, i) => ({ c, p: parts[i].p || '', d: (parts[i].d || []).slice(0, 2) })),
    };
  }

  /** Card ref for a word: its words.json id, or the same scheme computed for words without audio. */
  wordId(s, t) { return lookupWord(this.words, s, t)?.id || idOf(s); }

  /** Entry for a card ref, including words without audio (their id encodes the characters). */
  wordById(id) {
    const w = this.wordsById.get(id);
    if (w) return w;
    if (!/^w(_[0-9a-f]{4,6})+$/.test(id || '')) return undefined;
    const s = id.slice(2).split('_').map((x) => String.fromCodePoint(parseInt(x, 16))).join('');
    return this.lookup(s);
  }

  /** All readings of a heteronym as [{ p, d }] (from dict.json), or null for single-reading words. */
  readings(s) { const e = this.dict[s]; return e && Array.isArray(e.r) && e.r.length > 1 ? e.r : null; }

  /** True for a machine voice (manifest.sources[].synthetic). */
  isSynthetic(clip) { return !!this.manifest?.sources?.some((x) => x.synthetic && x.id === clip.src); }

  /** Dictionary pinyin strings of a word (all readings), [] if it is not listed. */
  pinyinOf(s) {
    const all = this.dict[s]?.r;
    if (all && all.length) return all.map((r) => r.p);
    const p = lookupWord(this.words, s)?.p || this.dict[s]?.p;
    return p ? [p] : [];
  }

  /** True when the word has at least one audio clip. */
  hasAudio(s, t) { const w = lookupWord(this.words, s, t); return !!(w && w.clips && w.clips.length); }

  /** Absolute-or-relative URL of a clip file. */
  clipUrl(file) { return this.clipBase + String(file).replace(/^\.?\//, ''); }

  /** Words of one HSK level. */
  wordsAtLevel(level) { return this.words.filter((w) => w.hsk === level); }
}

/** Load the bundle from dataDir. words/sentences failures degrade to empty lists. */
export async function loadData(dataDir = DATA_DIR) {
  const manifest = await fetchJSON(dataDir + 'manifest.json');
  const files = manifest.files || {};
  const [words, sentences, dict, hsk] = await Promise.all([
    fetchJSON(dataDir + (files.words || 'words.json')).catch((e) => { console.warn(e); return []; }),
    fetchJSON(dataDir + (files.sentences || 'sentences.json')).catch((e) => { console.warn(e); return []; }),
    files.dict ? fetchJSON(dataDir + files.dict).catch((e) => { console.warn(e); return null; }) : Promise.resolve(null),
    files.hsk ? fetchJSON(dataDir + files.hsk).catch((e) => { console.warn(e); return null; }) : Promise.resolve(null),
  ]);
  return new DataBundle(manifest, words, sentences, dataDir, dict, hsk);
}

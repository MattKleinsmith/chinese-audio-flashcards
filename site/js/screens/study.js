// screens/study.js — the card UI (PLAN §5.4).
// Reading a word (kind 'word') takes three steps: characters, silently → pinyin and the
// recording, if there is one → meaning and the grade bar.
// Hearing a word (kind 'listen') or a sentence:
// Front: big Play/Pause button, one control row (restart, back 2 s, 0.25× toggle; for a
// single word just restart and "replay at 0.25×"),
// a 0.25× slow-down toggle, a Hint button and Show answer.
// Back: word card (hanzi, tone-coloured pinyin, definitions, HSK badge) or sentence card
// (tappable tokens with per-character pinyin in a two-row CSS grid, definition popover,
// + Add to vocab), the same transport controls (smaller), and the Again / Hard / Good / Easy
// grade bar.
//
// HARD REQUIREMENT: no elapsed time, no progress bar, no duration and no waveform for the
// audio, anywhere on this screen. The only audio UI is the Replay button (with a pulsing ring
// while playing). The session counter "done/total" counts CARDS, not audio time.

import { h, clear, pinyinEl, glossList, formatDuration, plural, dismissToast, hskLabel, syllableEl } from '../util.js';
import { gradeCard, previewIntervals } from '../scheduler.js';
import { preload, SLOW_RATE, normaliseRate, REWIND_STEPS } from '../audio.js';
import { sentenceTokens, isKnownToken, clipKey, orderReadings } from '../queue.js';
import { numericToMarks, toneOf } from '../pinyin.js';
import { spokenWord, spokenSentence } from '../sandhi.js';
import { MODES } from './home.js';

const GRADES = [
  { id: 'again', label: 'Again', key: '1' },
  { id: 'hard', label: 'Hard', key: '2' },
  { id: 'good', label: 'Good', key: '3' },
  { id: 'easy', label: 'Easy', key: '4' },
];

const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

export function render(root, app, [mode]) {
  const { state, data, player } = app;
  const modeInfo = MODES.find((m) => m.id === mode) || MODES[0];
  const settings = state.settings;
  const isWords = mode !== 'sentences'; // single words, seen or heard
  player.setRate(isWords ? 1 : normaliseRate(settings.rate));
  dismissToast(0); // the card needs the whole screen

  const session = {
    mode, queue: state.buildQueue(mode), pos: 0, done: 0, again: 0, extra: false,
    earlier: { done: 0, again: 0 }, // batches finished before this one ("Study more")
  };
  // Time spent: runs while a card is up and the app is on screen, over all batches.
  const clock = {
    ms: 0, since: null,
    run(on) {
      if (on && this.since === null) this.since = Date.now();
      else if (!on && this.since !== null) { this.ms += Date.now() - this.since; this.since = null; }
    },
  };
  const onVisibility = () => clock.run(!document.hidden && !!item);
  document.addEventListener('visibilitychange', onVisibility);

  // Leaving with cards done shows the summary first. The first grade adds a history entry, so the
  // phone's back gesture lands here as well as the ← button; from the summary, back goes home.
  let guarded = false;
  const guardExit = () => { if (!guarded) { guarded = true; window.history.pushState(null, '', location.href); } };
  const onPopState = () => {
    if (!guarded || !location.hash.startsWith('#/study/')) return;
    if (busy) { setTimeout(onPopState, 50); return; } // a grade is still being saved
    guarded = false;
    if (item && session.done + session.earlier.done) showSummary();
    else window.history.back();
  };
  window.addEventListener('popstate', onPopState);
  app.session = { mode, done: 0, total: session.queue.length };

  // Per-card view state.
  let item = null; let card = null; let content = null; let clip = null;
  let spoken = []; // per syllable { p, said }, see sandhi.js
  let revealed = false; let soundShown = false; let shownAt = 0; let busy = false;
  // Hints on the front: how many syllables' pinyin are shown, and which of those also show
  // their character (tapped). Reset for every card.
  let hintCount = 0; let hintChars = new Set();

  // ---- Static chrome --------------------------------------------------------------------------
  const counter = h('span', { class: 'session-count', 'data-testid': 'session-count', 'aria-label': 'Cards done this session' });
  const menu = h('div', { class: 'menu', role: 'menu', hidden: true },
    h('button', { type: 'button', role: 'menuitem', 'data-testid': 'menu-undo', 'aria-label': 'Undo last grade', onclick: () => { closeMenu(); undo(); } }, 'Undo last card'),
    h('button', { type: 'button', role: 'menuitem', 'data-testid': 'menu-skip', 'aria-label': 'Skip card', onclick: () => { closeMenu(); skip(); } }, 'Skip'),
    h('button', { type: 'button', role: 'menuitem', 'data-testid': 'menu-suspend', 'aria-label': 'Suspend card', onclick: () => { closeMenu(); suspendCard(); } }, 'Suspend card'),
    h('button', { type: 'button', role: 'menuitem', 'data-testid': 'menu-bad-audio', 'aria-label': 'Report bad audio', onclick: () => { closeMenu(); reportBadAudio(); } }, 'Report bad audio'),
    h('button', {
      type: 'button', role: 'menuitemcheckbox', 'data-testid': 'menu-pinyin', 'aria-checked': String(settings.showPinyin === true),
      'aria-label': 'Show pinyin',
      onclick: async (e) => {
        const btn = e.currentTarget; // null after the await, so capture it first
        closeMenu();
        await state.setSetting('showPinyin', settings.showPinyin !== true);
        btn.setAttribute('aria-checked', String(settings.showPinyin === true));
        btn.textContent = settings.showPinyin === true ? 'Hide pinyin' : 'Show pinyin';
        if (item && revealed) renderCard();
      },
    }, settings.showPinyin === true ? 'Hide pinyin' : 'Show pinyin'));
  const menuBtn = h('button', {
    class: 'icon-btn', type: 'button', 'aria-label': 'Card menu', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'data-testid': 'menu',
    onclick: (e) => { e.stopPropagation(); menu.hidden ? openMenu() : closeMenu(); },
  }, '≡');
  function openMenu() { menu.hidden = false; menuBtn.setAttribute('aria-expanded', 'true'); }
  function closeMenu() { menu.hidden = true; menuBtn.setAttribute('aria-expanded', 'false'); }

  // Undo history: one entry per grade or skip, newest last (see undo()).
  const history = [];
  const undoBtn = h('button', {
    class: 'icon-btn undo', type: 'button', 'data-testid': 'undo', 'aria-label': 'Undo: go back to the previous card', title: 'Undo', disabled: true,
    onclick: () => undo(),
  });
  // Drawn, not typed: iOS has no proper glyph for ↶.
  const UNDO_ICON = '<svg class="undo-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5 4 9.5 8.5 14M4 9.5h10a5.5 5.5 0 0 1 0 11h-3"/></svg>';
  undoBtn.innerHTML = UNDO_ICON;
  const undoIcon = () => { const s = h('span', {}); s.innerHTML = UNDO_ICON; return s; };
  const paintUndo = () => { undoBtn.disabled = history.length === 0; };

  const bar = h('div', { class: 'study-bar' },
    h('a', { class: 'icon-btn', href: '#/', 'data-testid': 'study-back', 'aria-label': 'Stop studying',
      onclick: (e) => { if (guarded && item) { e.preventDefault(); window.history.back(); } } }, '←'),
    h('span', { class: 'mode-name' }, modeInfo.label),
    undoBtn,
    counter,
    h('span', { class: 'menu-wrap' }, menuBtn, menu));

  const cardArea = h('div', { class: 'card-area', 'data-testid': 'card-area' });
  const actions = h('div', { class: 'actions' });
  const screen = h('div', { class: 'screen study', 'data-testid': 'study' }, bar, cardArea, actions);
  root.append(screen);

  const onDocClick = (e) => {
    if (!menu.hidden && !menu.contains(e.target) && e.target !== menuBtn) closeMenu();
  };
  document.addEventListener('click', onDocClick);
  // Word popover: any tap outside it closes it (tapping another word opens that one instead).
  // Capture phase so it runs before the tapped control's own handler.
  const onDocPointer = (e) => {
    if (popover && !popover.contains(e.target) && !e.target.closest?.('.tok')) closePopover();
  };
  document.addEventListener('pointerdown', onDocPointer, true);

  // ---- Transport: play/pause, restart, rewind steps, speed --------------------------------------
  // The only audio UI. Relative rewinds and a speed choice are fine; elapsed time, duration,
  // a seek bar or a waveform are not (see HARD REQUIREMENT above).
  const replayHint = h('span', { class: 'replay-hint', 'aria-hidden': 'true' });
  // SVG icons in a 24×24 box: the pause bars are geometrically centred, the play triangle's
  // centroid sits on the centre (optical centring), so neither needs a CSS nudge.
  const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5 L19.5 12 L8.5 19 Z"/></svg>';
  const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1"/><rect x="13.5" y="5" width="4" height="14" rx="1"/></svg>';
  const replayIcon = h('span', { class: 'replay-icon', 'aria-hidden': 'true', 'data-icon': 'play' });
  replayIcon.innerHTML = ICON_PLAY;
  const replayBtn = h('button', {
    class: 'replay', type: 'button', 'data-testid': 'replay', 'aria-label': 'Play audio',
    onclick: (e) => { e.stopPropagation(); togglePlay(); },
  }, replayIcon, replayHint);

  const fmtStep = (sec) => (sec >= 1 ? `−${sec}s` : `−${String(sec).replace(/^0/, '')}s`);
  const transport = h('div', { class: 'transport', role: 'group', 'aria-label': 'Playback controls', 'data-testid': 'transport',
    onclick: (e) => e.stopPropagation() },
    h('button', { class: 'tbtn', type: 'button', 'data-testid': 'restart', 'aria-label': 'Restart from the beginning', title: 'Restart',
      onclick: () => playCurrent() }, '↺'),
    ...(isWords ? [] : REWIND_STEPS).map((sec) => h('button', {
      class: 'tbtn', type: 'button', 'data-testid': `rewind-${sec}`, 'aria-label': `Go back ${sec} second${sec === 1 ? '' : 's'}`,
      onclick: () => { if (clip) player.seekBy(-sec); },
    }, fmtStep(sec))));

  // Sentences: a slow-down toggle, 0.25× (pitch preserved) on, natural speed off. Remembered.
  // Words: a button that replays the word once at 0.25×; everything else plays at natural speed.
  const slowBtn = isWords ? h('button', {
    class: 'tbtn', type: 'button', 'data-testid': 'speed-slow', 'aria-label': `Replay at ${SLOW_RATE}×`,
    onclick: () => playCurrent(SLOW_RATE),
  }, `${SLOW_RATE}×`) : h('button', {
    class: 'tbtn speed-toggle', type: 'button', role: 'switch', 'data-testid': 'speed-slow', 'aria-label': `Slow down to ${SLOW_RATE}×`,
    onclick: () => setRate(player.rate === SLOW_RATE ? 1 : SLOW_RATE),
  }, `${SLOW_RATE}×`);
  transport.append(slowBtn); // same row as restart / rewind
  function paintSpeeds() {
    if (isWords) return;
    const on = player.rate === SLOW_RATE;
    slowBtn.classList.toggle('active', on);
    slowBtn.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  async function setRate(r) {
    player.setRate(normaliseRate(r));
    paintSpeeds();
    await state.setSetting('rate', player.rate);
  }
  paintSpeeds();

  // Reading a word: under the transport row, wherever that is shown. A second tap straight after
  // the first is a double tap, not a verdict on the next voice, which has not been heard yet.
  let reportedAt = 0;
  const badAudioBtn = h('button', {
    class: 'report-audio', type: 'button', 'data-testid': 'report-audio',
    onclick: (e) => {
      e.stopPropagation();
      if (Date.now() - reportedAt < 700) return;
      reportedAt = Date.now();
      reportBadAudio();
    },
  }, 'Report bad audio');

  const setAudioState = (st) => {
    if (isWords && st === 'ended') player.setRate(1); // the slow replay is over
    const playing = st === 'playing' || st === 'loading';
    replayBtn.classList.toggle('playing', playing);
    replayBtn.classList.toggle('paused', st === 'paused');
    replayBtn.classList.toggle('blocked', st === 'blocked' || st === 'error');
    const icon = playing ? 'pause' : 'play';
    if (replayIcon.dataset.icon !== icon) { replayIcon.dataset.icon = icon; replayIcon.innerHTML = playing ? ICON_PAUSE : ICON_PLAY; }
    replayBtn.setAttribute('aria-label', playing ? 'Pause audio' : st === 'paused' ? 'Resume audio' : 'Play audio');
    replayHint.textContent = st === 'error' ? 'Audio failed · tap to retry' : st === 'paused' ? 'Paused' : '';
  };
  const unsubscribe = player.onChange(setAudioState);

  /** A word to read stays silent until its pinyin is shown: the sound is part of the answer. */
  const audioReady = () => !!clip && (item?.kind !== 'word' || soundShown);

  /** Play from the start. `rate` applies to words only; sentences keep the toggle's speed. */
  async function playCurrent(rate = 1) {
    if (!audioReady()) return;
    if (isWords) player.setRate(rate);
    const res = await player.play(data.clipUrl(clip.file));
    if (res === 'blocked') setAudioState('blocked');
  }
  async function togglePlay() {
    if (!audioReady()) return;
    const res = await player.toggle();
    if (res === 'blocked') setAudioState('blocked');
  }

  // ---- Flow -----------------------------------------------------------------------------------
  function updateCounter() {
    counter.textContent = `${session.done}/${session.queue.length}`;
    app.session = { mode, done: session.done, total: session.queue.length, pos: session.pos, revealed, cardId: item?.cardId || null };
  }

  /** One voice per review; the next review of the word moves on to the next voice. */
  function chooseClip(kind, c, st) {
    if (kind === 'sentence') return c.clip;
    const usable = (c.clips || []).filter((x) => !state.suspendedClips.has(clipKey(x)));
    if (!usable.length) return null;
    const start = [...c.id].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 0); // words start on different voices
    return usable[(start + (st?.reps || 0)) % usable.length];
  }

  function clipFor(it) {
    if (it.kind !== 'sentence') { const w = data.wordById(it.ref); return w ? chooseClip('word', w, state.cards.get(it.cardId)?.state) : null; }
    const s = data.sentencesById.get(it.ref); return s ? s.clip : null;
  }

  function warm(n) {
    for (const it of session.queue.slice(session.pos + 1, session.pos + 1 + n)) {
      const c = clipFor(it);
      if (c) preload(data.clipUrl(c.file));
    }
  }

  async function showCard() {
    closeMenu();
    if (session.pos >= session.queue.length) { showSummary(); return; }
    item = session.queue[session.pos];
    content = item.kind === 'sentence' ? data.sentencesById.get(item.ref) : data.wordById(item.ref);
    if (!content) { session.queue.splice(session.pos, 1); return showCard(); } // data changed; skip silently
    spoken = item.kind === 'sentence' ? spokenSentence(content, (s) => data.pinyinOf(s)) : spokenWord(content.s, content.p, (s) => data.pinyinOf(s).length > 0);
    card = await state.ensureCard(item);
    clip = chooseClip(item.kind, content, card.state);
    if (!clip && item.kind !== 'word') { session.queue.splice(session.pos, 1); return showCard(); } // every clip was reported bad
    revealed = false; soundShown = false;
    hintCount = 0; hintChars = new Set();
    shownAt = Date.now();
    clock.run(!document.hidden);
    renderCard();
    updateCounter();
    if (item.kind === 'word') player.stop(); // the previous card's audio must not run on
    if (!clip) { warm(3); return; }
    player.load(data.clipUrl(clip.file));
    setAudioState('idle');
    if (item.kind === 'word') { /* plays with the pinyin */ } else if (settings.autoplay) playCurrent();
    else setAudioState('blocked');
    preload(data.clipUrl(clip.file));
    warm(3);
  }

  function renderCard() {
    paintUndo();
    // Nothing to report on a word to read until its recording can be heard.
    menu.querySelector('[data-testid=menu-bad-audio]').hidden = item.kind === 'word' && !audioReady();
    clear(cardArea); clear(actions);
    cardArea.classList.toggle('revealed', revealed);
    cardArea.classList.remove('reading');
    replayBtn.classList.toggle('small', revealed || item.kind === 'word');
    transport.classList.toggle('small', revealed || item.kind === 'word');
    if (item.kind === 'word') { renderReading(); return; }
    cardArea.append(replayBtn, transport);

    if (!revealed) {
      cardArea.append(hintArea());
      // Tapping anywhere on the lower half of the card reveals the answer.
      cardArea.append(h('div', { class: 'reveal-zone', 'data-testid': 'reveal-zone', 'aria-hidden': 'true', onclick: advance }));
      actions.append(h('button', { class: 'btn primary block big', type: 'button', 'data-testid': 'reveal', 'aria-label': 'Show answer', onclick: advance }, 'Show answer'));
      return;
    }

    cardArea.append(item.kind === 'listen' ? wordBack(content) : sentenceBack(content));
    renderGrades();
  }

  /** Characters → + pinyin and audio → + meaning. Each step adds below, so nothing moves. */
  function renderReading() {
    const w = content;
    cardArea.classList.add('reading');
    cardArea.append(
      ...wordHead(w, soundShown),
      ...(audioReady() ? [replayBtn, transport, badAudioBtn] : []),
      ...(revealed ? wordMeaning(w) : []));
    if (revealed) { renderGrades(); return; }
    if (item.add && !soundShown) cardArea.append(h('span', { class: 'badge', 'data-testid': 'new-word' }, 'New word'));
    const label = soundShown ? 'Show meaning' : 'Show pinyin';
    cardArea.append(h('div', { class: 'reveal-zone', 'data-testid': 'reveal-zone', 'aria-hidden': 'true', onclick: advance }));
    actions.append(h('button', { class: 'btn primary block big', type: 'button', 'data-testid': soundShown ? 'reveal' : 'reveal-pinyin', 'aria-label': label, onclick: advance }, label));
  }

  function renderGrades() {
    const labels = previewIntervals(card.state, Date.now());
    actions.append(h('div', { class: 'grades', role: 'group', 'aria-label': 'Grade your answer' },
      GRADES.map((g) => h('button', {
        class: `btn grade grade-${g.id}`, type: 'button', 'data-testid': `grade-${g.id}`,
        'aria-label': `${g.label}, next in ${labels[g.id]}`, onclick: () => grade(g.id),
      }, h('span', { class: 'grade-label' }, g.label), h('span', { class: 'grade-ivl' }, labels[g.id])))));
  }

  // ---- Hints (front only) ----------------------------------------------------------------------
  // Each Hint tap reveals the pinyin of the next syllable, as spoken (sound only). Tapping a
  // revealed syllable also shows its character. Nothing reveals the sentence length or word
  // boundaries: revealed syllables are followed by "…" while more remain.
  function hintSyllables() {
    if (item.kind === 'sentence') return content.chars.map((c, i) => ({ c, ...spoken[i] }));
    const chars = [...content.s];
    return chars.length === spoken.length ? chars.map((c, i) => ({ c, ...spoken[i] })) : [{ c: content.s, p: content.p || '' }];
  }

  function hintArea() {
    const syls = hintSyllables();
    const more = hintCount < syls.length;
    const strip = h('div', { class: 'hint-strip', lang: 'zh-Hans', 'data-testid': 'hint-strip', 'aria-live': 'polite' },
      syls.slice(0, hintCount).map((x, i) => h('button', {
        class: `hint-syl${hintChars.has(i) ? ' with-char' : ''}`, type: 'button', 'data-testid': 'hint-syl',
        'aria-label': hintChars.has(i) ? `${x.c} ${numericToMarks(x.said || x.p)}` : `${numericToMarks(x.said || x.p)}, tap to show the character`,
        onclick: (e) => { e.stopPropagation(); if (hintChars.has(i)) hintChars.delete(i); else hintChars.add(i); renderCard(); },
      }, hintChars.has(i) ? h('span', { class: 'hint-hz' }, x.c) : null, h('span', { class: 'hint-py', lang: 'zh-Latn-pinyin' }, syllableEl(x)))),
      hintCount && more ? h('span', { class: 'hint-more', 'aria-hidden': 'true' }, '…') : null);
    const btn = h('button', {
      class: 'chip toggle hint-btn', type: 'button', 'data-testid': 'hint', disabled: !more,
      'aria-label': more ? 'Hint: show the next syllable' : 'All syllables shown',
      onclick: (e) => { e.stopPropagation(); showHint(); },
    }, !more ? 'All syllables shown' : hintCount ? 'Next syllable' : 'Hint');
    return h('div', { class: 'hints', 'data-testid': 'hints', onclick: (e) => e.stopPropagation() },
      hintCount ? strip : null, btn,
      hintCount === 1 && !hintChars.size ? h('p', { class: 'muted small hint-tip' }, 'Tap a syllable to see its character') : null);
  }

  function showHint() {
    if (revealed || !item || item.kind === 'word') return;
    if (hintCount < hintSyllables().length) { hintCount++; renderCard(); }
  }

  /** Next step of the card: a word to read shows its pinyin before its meaning. */
  function advance() {
    if (revealed || !item) return;
    if (item.kind !== 'word' || soundShown) {
      reveal();
      // A word heard first is heard again with its characters in view, from the start.
      if (item.kind === 'listen' && settings.autoplay) playCurrent();
      return;
    }
    soundShown = true;
    renderCard();
    if (settings.autoplay) playCurrent();
  }

  function reveal() {
    if (revealed || !item) return;
    revealed = true; soundShown = true;
    renderCard();
    updateCounter();
  }

  async function grade(g) {
    if (busy || !revealed) return;
    busy = true;
    guardExit();
    try {
      const now = Date.now();
      const wasNew = !card.state || card.state.status === 'new';
      const before = item.kind === 'sentence' ? null : state.unlockProgress();
      const next = { ...card, state: gradeCard(card.state, g, now) };
      if (wasNew && !next.introducedAt) next.introducedAt = now;
      const entry = { kind: 'grade', item, pos: session.pos, cardBefore: structuredClone(card), done: session.done, again: session.again, earlier: session.earlier, reviewId: null, insertedAt: null, addedWord: null };
      await state.saveCard(next);
      // A new word joins the vocab as soon as it has been studied, which unlocks its sentences.
      if (item.add && !state.vocab.has(item.add.s)) {
        await state.addVocab([item.add], 'new', content.hsk ? hskLabel(content.hsk) : undefined);
        entry.addedWord = item.add.s;
      }
      entry.reviewId = await state.logReview({ cardId: item.cardId, ts: now, grade: g, elapsedMs: now - shownAt,
        ...(hintCount ? { hints: hintCount, hintChars: hintChars.size } : {}) });
      session.done++;
      if (g === 'again') {
        session.again++;
        // Learning step inside the session: show it again 3–6 positions later.
        const at = Math.min(session.queue.length, session.pos + randInt(3, 6));
        session.queue.splice(at, 0, { ...item });
        entry.insertedAt = at;
      }
      history.push(entry);
      session.pos++;
      if (before) {
        const after = state.unlockProgress();
        const gain = after.unlocked - before.unlocked;
        if (gain > 0) app.toast(`🎉 +${plural(gain, 'sentence')} unlocked · ${after.unlocked} / ${after.total}`, { ms: 2500 });
      }
      await showCard();
    } finally { busy = false; }
  }

  function removeLater(cardId) {
    session.queue = session.queue.filter((it, i) => i <= session.pos || it.cardId !== cardId);
  }

  async function skip() {
    if (item) history.push({ kind: 'skip', item, pos: session.pos, cardBefore: null, done: session.done, again: session.again, earlier: session.earlier, reviewId: null, insertedAt: null });
    session.pos++;
    await showCard();
  }

  /**
   * Undo: go back to the previous card, shown revealed, with that grade reverted (card schedule
   * restored, review-log row removed, session counters rewound). Useful for "wait, show me that
   * one again" as much as for mis-taps.
   */
  async function undo() {
    if (busy) return;
    const entry = history.pop();
    paintUndo();
    if (!entry) { app.toast('Nothing to undo'); return; }
    busy = true;
    try {
      if (entry.insertedAt !== null && session.queue[entry.insertedAt]?.cardId === entry.item.cardId) session.queue.splice(entry.insertedAt, 1);
      if (entry.cardBefore) await state.saveCard(entry.cardBefore);
      if (entry.addedWord) await state.removeVocab([entry.addedWord]);
      if (entry.reviewId !== null && entry.reviewId !== undefined) await state.deleteReview(entry.reviewId);
      session.done = entry.done; session.again = entry.again; session.earlier = entry.earlier; session.pos = entry.pos;
      if (session.queue[session.pos]?.cardId !== entry.item.cardId) session.queue.splice(session.pos, 0, entry.item);
    } finally { busy = false; }
    await showCard();
    reveal();
    app.toast(entry.kind === 'grade' ? 'Undid the last grade — grade it again' : 'Back to the skipped card', { ms: 2500 });
  }

  async function suspendCard() {
    await state.saveCard({ ...card, suspended: true });
    removeLater(item.cardId);
    app.toast('Card suspended');
    session.pos++;
    await showCard();
  }

  async function reportBadAudio() {
    if (!clip) { app.toast('This word has no recording'); return; }
    const key = clipKey(clip);
    if (item.kind === 'word') { // still a card to read, with another voice or none
      if (!audioReady()) return;
      const saved = [
        state.logReview({ cardId: item.cardId, ts: Date.now(), grade: 'bad-audio', elapsedMs: Date.now() - shownAt, clipId: key }),
        state.suspendClip(key), // takes effect at once, so chooseClip cannot return this clip
      ];
      player.stop();
      clip = chooseClip('word', content, card.state);
      renderCard();
      app.toast(clip ? 'Thanks. Trying another voice' : 'Thanks. This word has no other recording', { ms: 2500 });
      playCurrent();
      await Promise.all(saved);
      return;
    }
    await state.logReview({ cardId: item.cardId, ts: Date.now(), grade: 'bad-audio', elapsedMs: Date.now() - shownAt, clipId: key });
    await state.suspendClip(key);
    app.toast('Thanks — that clip won’t be played again');
    if (item.kind === 'sentence' || !(content.clips || []).some((c) => !state.suspendedClips.has(clipKey(c)))) removeLater(item.cardId);
    session.pos++;
    await showCard();
  }

  // ---- Answers --------------------------------------------------------------------------------
  /** Sticky on/off chips shown on the card back (pinyin, machine translation). Each flips a
   *  persistent setting and re-renders the card, so a choice made here applies to the following
   *  cards too until it is flipped back. */
  function settingChip(key, label, testid) {
    const on = settings[key] === true;
    return h('button', {
      class: `chip toggle${on ? ' on' : ''}`, type: 'button', role: 'switch', 'aria-checked': String(on),
      'data-testid': testid, 'aria-label': `Show ${label.toLowerCase()}`,
      onclick: async (e) => {
        e.stopPropagation();
        await state.setSetting(key, !on);
        if (key === 'showPinyin') {
          const mi = menu.querySelector('[data-testid=menu-pinyin]');
          if (mi) { mi.setAttribute('aria-checked', String(!on)); mi.textContent = on ? 'Show pinyin' : 'Hide pinyin'; }
        }
        renderCard();
      },
    }, `${on ? '✓ ' : ''}${label}`);
  }
  const pinyinToggle = () => settingChip('showPinyin', 'Pinyin', 'card-pinyin');
  const translationToggle = () => settingChip('showTranslation', 'Machine translation', 'card-translation');
  const spacingToggle = () => settingChip('showSpacing', 'Word spacing', 'card-spacing');

  /** Hanzi split into per-character spans coloured by the tone of the matching pinyin syllable. */
  function colouredHanzi(hanzi, pinyin, toneColors) {
    const chars = [...hanzi];
    const syl = String(pinyin || '').trim().split(/\s+/).filter(Boolean);
    if (!toneColors || syl.length !== chars.length) return [hanzi];
    return chars.map((c, i) => h('span', { class: `hz t${toneOf(syl[i])}` }, c));
  }

  /** Characters, then (once shown) pinyin; colours follow the pinyin so they give nothing away. */
  function wordHead(w, withPinyin) {
    const tc = settings.toneColors && withPinyin;
    return [
      h('div', { class: 'hanzi', lang: 'zh-Hans', 'data-testid': withPinyin ? 'answer-hanzi' : 'word-front' }, ...colouredHanzi(w.w || w.s, w.p, tc)),
      settings.showTraditional && w.t && w.t !== w.s ? h('div', { class: 'trad muted', lang: 'zh-Hant' }, w.t) : null,
      withPinyin ? pinyinEl(w.p, { toneColors: tc, className: 'pinyin big', spoken }) : null,
    ].filter(Boolean);
  }

  /** What passing this word by ear adds right now: "+2 sentences when passed · 31 → 33 / 1994". */
  function unlockLine() {
    const now = state.unlockProgress();
    const then = state.unlockProgressIfPassed(card);
    const gain = then.unlocked - now.unlocked;
    if (gain <= 0) return null;
    return h('p', { class: 'unlock-line', 'data-testid': 'unlocks' },
      h('strong', {}, `+${plural(gain, 'sentence')}`), ' once passed',
      h('span', { class: 'muted small' }, `${now.unlocked} → ${then.unlocked} / ${then.total} unlocked`));
  }

  function wordMeaning(w) {
    const defs = glossList(w.d);
    const notes = [
      w.hsk ? h('span', { class: 'badge' }, hskLabel(w.hsk)) : null,
      clip && data.isSynthetic(clip) ? h('span', { class: 'muted small', 'data-testid': 'machine-voice' }, 'Machine voice') : null,
      item.kind === 'listen' ? unlockLine() : null,
      item.kind === 'word' && item.unlocks ? h('span', { class: 'muted small', 'data-testid': 'unlocks' }, `Last missing word in ${plural(item.unlocks, 'sentence')}`) : null,
    ].filter(Boolean);
    return [
      h('ul', { class: 'defs', 'data-testid': 'meaning' }, (defs.length ? defs.slice(0, 3) : ['No definition']).map((d) => h('li', {}, d))),
      // One line when reading, where the audio controls sit above and height is short.
      ...(item.kind === 'word' && notes.length ? [h('div', { class: 'word-notes' }, notes)] : notes),
    ];
  }

  function wordBack(w) {
    return h('div', { class: 'answer word-answer', 'data-testid': 'answer' }, ...wordHead(w, true), ...wordMeaning(w));
  }

  let popover = null;
  function closePopover() { if (popover) { popover.remove(); popover = null; } }

  function sentenceBack(s) {
    const showPy = settings.showPinyin === true;
    const tc = settings.toneColors && showPy;
    const toks = sentenceTokens(s);
    const vocabSet = new Set(state.vocab.keys());
    const spaced = settings.showSpacing === true;
    // Chinese is written without spaces; word gaps are an optional hint (a small gap is kept
    // when pinyin is shown so neighbouring syllables cannot run into each other).
    const wrap = h('div', { class: `sentence${showPy ? '' : ' no-pinyin'}${spaced ? ' spaced' : showPy ? ' tight' : ' unspaced'}`, lang: 'zh-Hans', 'data-testid': 'sentence' });
    s.tokens.forEach(([a, b], i) => {
      const text = toks[i];
      const known = isKnownToken(text, vocabSet);
      const tok = h('span', {
        class: 'tok', role: 'button', tabindex: '0', 'data-known': String(known), 'data-word': text,
        'data-testid': 'tok', 'aria-label': `${text}: show meaning`,
        onclick: (e) => { e.stopPropagation(); openPopover(tok, text, s.cp.slice(a, b), spoken.slice(a, b)); },
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); openPopover(tok, text, s.cp.slice(a, b), spoken.slice(a, b)); } },
      });
      // Two-row grid: hanzi on top, its pinyin (from `cp`) underneath, one column per char.
      for (let k = a; k < b; k++) {
        const { p: py = '' } = spoken[k] || {};
        tok.append(h('span', { class: `hz${tc ? ` t${toneOf(py)}` : ''}` }, s.chars[k]));
        if (showPy) tok.append(h('span', { class: `py${tc ? ` tones t${toneOf(py)}` : ''}`, lang: 'zh-Latn-pinyin' }, spoken[k]?.said ? syllableEl(spoken[k]) : numericToMarks(py)));
      }
      wrap.append(tok);
    });
    const box = h('div', { class: 'answer sentence-answer', 'data-testid': 'answer' }, wrap,
      s.en && settings.showTranslation === true
        ? h('p', { class: 'translation center', 'data-testid': 'translation', lang: 'en' }, s.en)
        : null,
      h('p', { class: 'muted small center' }, 'Tap a word for its meaning'),
      h('div', { class: 'card-tools' }, pinyinToggle(), spacingToggle(), s.en ? translationToggle() : null));
    box.addEventListener('click', (e) => { if (!e.target.closest('.popover')) closePopover(); });
    return box;
  }

  function openPopover(tokEl, text, cps, said) {
    closePopover();
    const w = data.lookup(text);
    const inVocab = state.vocab.has(text) || (w && state.vocab.has(w.s));
    // Heteronyms (重 zhòng / chóng): the reading used in this sentence first, the others below.
    const all = data.readings(text);
    const ordered = all ? orderReadings(all, cps.join(' ')) : null;
    const pinyin = ordered ? ordered[0].p : w ? w.p : cps.join(' ');
    const defs = ordered ? glossList(ordered[0].d) : w ? glossList(w.d) : [];
    const others = ordered ? ordered.slice(1) : [];
    const addBtn = inVocab
      ? h('span', { class: 'muted small' }, 'In your vocab ✓')
      : h('button', {
        class: 'btn small', type: 'button', 'data-testid': 'popover-add', 'aria-label': `Add ${text} to vocab`,
        onclick: async (e) => {
          e.stopPropagation();
          await state.addVocab([{ s: w ? w.s : text, t: w && w.t !== w.s ? w.t : undefined, p: pinyin }], 'import', 'From sentences');
          app.toast(`Added ${text}`);
          tokEl.dataset.known = 'true';
          closePopover();
        },
      }, '+ Add to vocab');
    popover = h('div', { class: 'popover', role: 'dialog', 'aria-label': `Meaning of ${text}`, 'data-testid': 'popover' },
      h('div', { class: 'pop-head' },
        h('span', { class: 'pop-hz', lang: 'zh-Hans' }, text),
        // In this sentence: show a changed tone only if the reading is the one being said.
        pinyinEl(pinyin, { toneColors: settings.toneColors, spoken: said.map((x) => x.p).join(' ') === pinyin ? said : null })),
      defs.length ? h('ul', { class: 'defs' }, defs.slice(0, 3).map((d) => h('li', {}, d)))
        : w && w.charGlosses
          ? h('ul', { class: 'defs chars' }, w.charGlosses.map((cg) => h('li', {}, h('span', { lang: 'zh-Hans' }, cg.c), ' ', pinyinEl(cg.p, { toneColors: settings.toneColors, className: 'pinyin small' }), cg.d.length ? ` — ${cg.d.join('; ')}` : '')))
          : h('p', { class: 'muted' }, 'no definition'),
      others.length ? h('div', { class: 'pop-alt', 'data-testid': 'popover-alt' },
        h('span', { class: 'muted small' }, 'Also read'),
        h('ul', { class: 'defs' }, others.map((r) => h('li', {},
          pinyinEl(r.p, { toneColors: settings.toneColors, className: 'pinyin small' }), ' ',
          h('span', { class: 'muted' }, glossList(r.d).slice(0, 2).join('; ')))))) : null,
      h('div', { class: 'pop-foot' }, w && w.hsk ? h('span', { class: 'badge' }, hskLabel(w.hsk)) : h('span'), addBtn));
    cardArea.append(popover);
    // Anchor below the token, clamped inside the card area.
    const area = cardArea.getBoundingClientRect();
    const r = tokEl.getBoundingClientRect();
    const width = Math.min(320, area.width - 16);
    popover.style.width = `${width}px`;
    popover.style.left = `${Math.max(8, Math.min(area.width - width - 8, r.left - area.left + r.width / 2 - width / 2))}px`;
    popover.style.top = `${r.bottom - area.top + cardArea.scrollTop + 8}px`;
  }

  /** Next batch: whatever is still due or within today's limits, else (extra) new cards beyond them. */
  function nextBatch() {
    const q = state.buildQueue(mode);
    return q.length ? { q, extra: false } : { q: state.buildQueue(mode, { extra: true }), extra: true };
  }

  // ---- Summary / empty ------------------------------------------------------------------------
  /** End of the queue, or stopped partway (cards left): what was done and the time spent. */
  function showSummary() {
    clock.run(false);
    const stopped = session.pos < session.queue.length;
    closePopover(); closeMenu();
    player.stop();
    item = null; clip = null;
    clear(cardArea); clear(actions);
    cardArea.classList.remove('revealed');
    updateCounter();
    const graded = session.earlier.done + session.done;
    const again = session.earlier.again + session.again;
    const accuracy = graded ? Math.round(((graded - again) / graded) * 100) : 0;
    if (!graded) {
      cardArea.append(h('div', { class: 'summary', 'data-testid': 'summary' },
        h('h2', {}, session.queue.length ? 'Session ended' : 'Nothing due right now'),
        h('p', { class: 'muted' }, session.queue.length ? '' : mode === 'sentences' ? 'Sentences unlock as you pass their words in Hear words.' : 'You are all caught up for today. Study extra new cards, or import more words.')));
    } else {
      cardArea.append(h('div', { class: 'summary', 'data-testid': 'summary' },
        h('h2', {}, 'Nice work'),
        h('div', { class: 'stats' },
          h('div', { class: 'stat' }, h('strong', { 'data-testid': 'summary-done' }, String(graded)), h('span', { class: 'muted small' }, 'cards')),
          h('div', { class: 'stat' }, h('strong', {}, `${accuracy}%`), h('span', { class: 'muted small' }, 'not “Again”')),
          h('div', { class: 'stat' }, h('strong', { 'data-testid': 'summary-time' }, formatDuration(clock.ms)), h('span', { class: 'muted small' }, 'time spent')))));
    }
    paintUndo();
    if (stopped) {
      actions.append(h('div', { class: 'row gap' },
        h('button', { class: 'btn grow', type: 'button', 'data-testid': 'keep-going', onclick: () => showCard() }, 'Keep going'),
        h('a', { class: 'btn primary grow', href: '#/', 'data-testid': 'study-home' }, 'Done')));
      return;
    }
    const moreLabel = nextBatch().extra ? 'Study extra new cards' : 'Study more';
    actions.append(h('div', { class: 'row gap' },
      history.length ? h('button', { class: 'btn grow', type: 'button', 'data-testid': 'summary-undo', 'aria-label': 'Undo last card', onclick: () => undo() }, undoIcon(), ' Last card') : null,
      h('button', {
        class: 'btn primary grow', type: 'button', 'data-testid': 'study-more', 'aria-label': moreLabel,
        onclick: () => {
          const { q } = nextBatch();
          if (!q.length) { app.toast(mode === 'sentences' ? 'No more sentences yet — pass more words in Hear words' : 'No more words to study — import more'); return; }
          app.toast(`${plural(q.length, 'more card')}`);
          session.earlier = { done: session.earlier.done + session.done, again: session.earlier.again + session.again };
          session.queue = q; session.pos = 0; session.done = 0; session.again = 0;
          showCard();
        },
      }, moreLabel),
      h('a', { class: 'btn grow', href: '#/', 'data-testid': 'study-home', 'aria-label': 'Home' }, 'Home')));
  }

  // ---- Keyboard: space = play/pause, Enter = next step, ← = back 2 s (sentences),
  //      r = restart, s = 0.25×, 1–4 = grade --------------------------------------
  const onKey = (e) => {
    if (e.target.closest && e.target.closest('input, textarea, select')) return;
    if (e.key === 'Escape' && popover) { closePopover(); return; }
    if (e.ctrlKey || e.metaKey || !item) return;
    if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'Enter' && !revealed && e.target === document.body) { e.preventDefault(); advance(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); if (audioReady() && !isWords) player.seekBy(-REWIND_STEPS[0]); }
    else if (e.key === 'r' || e.key === 'R') playCurrent();
    else if ((e.key === 'h' || e.key === 'H') && !revealed) { e.preventDefault(); showHint(); }
    else if (e.key === 'z' || e.key === 'Z' || e.key === 'Backspace') { e.preventDefault(); undo(); }
    else if (e.key === 's' || e.key === 'S') slowBtn.click();
    else if (revealed) { const g = GRADES.find((x) => x.key === e.key); if (g) { e.preventDefault(); grade(g.id); } }
  };
  document.addEventListener('keydown', onKey);

  // Copying a selection that lies inside a sentence yields just the characters, in order, with
  // no pinyin interleaved, so the text can be pasted straight into a translator or dictionary.
  const onCopy = (e) => {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const sentence = cardArea.querySelector('[data-testid=sentence]');
    if (!sentence || !sentence.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== sentence
      && !(range.intersectsNode(sentence) && cardArea.contains(range.commonAncestorContainer))) return;
    const text = [...sentence.querySelectorAll('.hz')].filter((el) => range.intersectsNode(el)).map((el) => el.textContent).join('');
    if (!text) return;
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
  };
  document.addEventListener('copy', onCopy);

  // Warm the cache for the first 10 cards (offline "waiting in line" use), then show card 1.
  for (const it of session.queue.slice(0, 10)) { const c = clipFor(it); if (c) preload(data.clipUrl(c.file)); }
  showCard();

  return () => {
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('copy', onCopy);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('popstate', onPopState);
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('pointerdown', onDocPointer, true);
    unsubscribe();
    player.stop();
    app.session = null;
  };
}

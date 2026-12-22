// screens/home.js — home screen: empty state with import / HSK quick-start, or the mode
// tiles (read words / hear words / hear sentences) with due · new counts and overall progress. PLAN §5.2.

import { h, relTime } from '../util.js';
import { summariseReviews } from './activity.js';

export const MODES = [
  { id: 'words', label: 'Read words', zh: '词' },
  { id: 'listen', label: 'Hear words', zh: '听' },
  { id: 'sentences', label: 'Hear sentences', zh: '句' },
];

function lastMode() {
  try { return localStorage.getItem('clf-last-mode') || ''; } catch { return ''; }
}

export function render(root, app) {
  const { state } = app;
  const screen = h('div', { class: 'screen home' });
  root.append(screen);

  if (state.vocab.size === 0) {
    screen.append(h('section', { class: 'empty', 'data-testid': 'empty-state' },
      h('div', { class: 'empty-glyph', 'aria-hidden': 'true', lang: 'zh-Hans' }, '听'),
      h('h1', {}, 'Train your ear on words you already know'),
      h('p', { class: 'muted' }, 'Hear a native speaker, then check the characters and pinyin. Even one card is a win.'),
      h('a', { class: 'btn primary block', href: '#/import', 'data-testid': 'cta-import', 'aria-label': 'Import words' }, 'Import words'),
      h('a', { class: 'btn block', href: '#/import', 'data-testid': 'cta-hsk', 'aria-label': 'Quick start with HSK levels',
        onclick: (e) => { e.preventDefault(); app.importFocus = 'hsk'; app.navigate('#/import'); } }, 'Quick start with HSK levels')));
    return;
  }

  const stats = state.stats();
  const last = lastMode();
  const totals = {
    words: { done: stats.wordsRead, total: state.vocab.size, label: 'passed by sight', testid: 'stat-sight' },
    listen: { done: stats.listen.passed, total: stats.listen.total, label: 'passed by ear', testid: 'stat-listen',
      note: stats.wordsNoAudio ? `Your other ${stats.wordsNoAudio} words have no recording` : null },
    sentences: { done: stats.sentencesUnlocked, total: stats.sentencesTotal, label: 'unlocked', testid: 'stat-sentences',
      note: stats.sentencesUnlocked ? null : 'Pass words in Hear words to unlock the first ones' },
  };

  // "Today" line per tile, read back from the review log in IndexedDB (not from memory), so it
  // doubles as confirmation that finished cards were saved on this device.
  const todayEls = new Map();
  const todayLine = (mode) => {
    const el = h('p', { class: 'today small', 'data-testid': `today-${mode}` }, '');
    todayEls.set(mode, el);
    return el;
  };
  (async () => {
    let reviews = [];
    try { reviews = (await app.db.getAll('reviews')) || []; } catch { /* leave empty */ }
    const prefix = { words: 'word:', listen: 'listen:', sentences: 'sentence:' };
    for (const [mode, el] of todayEls) {
      const mine = reviews.filter((r) => r && typeof r.cardId === 'string' && r.cardId.startsWith(prefix[mode]));
      const sum = summariseReviews(mine, { dayStart: state.settings.dayStart, days: 1 });
      const t = sum.today;
      if (t.reviews) {
        el.append(h('span', { class: 'today-count' }, 'Today: ',
          h('strong', { 'data-testid': `today-reviews-${mode}` }, String(t.reviews)), ` review${t.reviews === 1 ? '' : 's'} · `,
          h('strong', {}, String(t.cards)), ` card${t.cards === 1 ? '' : 's'}`),
          h('span', { class: 'saved' }, ` · ✓ saved ${relTime(sum.last)}`));
      } else if (sum.last) {
        el.append(h('span', { class: 'muted' }, `Nothing yet today · last session ${relTime(sum.last)}`));
      } else {
        el.remove();
      }
    }
  })();
  const tiles = h('section', { class: 'tiles', 'aria-label': 'Study modes' });
  for (const m of MODES) {
    const c = stats[m.id];
    const empty = c.due + c.new === 0;
    tiles.append(h('div', { class: `tile${m.id === last ? ' last' : ''}`, 'data-testid': `tile-${m.id}` },
      h('div', { class: 'tile-head' },
        h('span', { class: 'tile-zh', lang: 'zh-Hans', 'aria-hidden': 'true' }, m.zh),
        h('div', { class: 'grow' },
          h('h2', {}, m.label),
          h('p', { class: 'counts' },
            h('span', { class: 'due', 'data-testid': `due-${m.id}` }, String(c.due)), ' due · ',
            h('span', { class: 'new', 'data-testid': `new-${m.id}` }, String(c.new)), ' new')),
        h('button', {
          class: `btn ${empty ? '' : 'primary'}`, type: 'button', 'data-testid': `start-${m.id}`,
          'aria-label': `Start ${m.label}`,
          // The tap is a user gesture: unlock audio synchronously so autoplay works on mobile.
          onclick: () => {
            app.player.unlock();
            try { localStorage.setItem('clf-last-mode', m.id); } catch { /* ignore */ }
            app.navigate(`#/study/${m.id}`);
          },
        }, empty ? 'Extra' : 'Start')),
      progress(totals[m.id]),
      c.waiting ? h('p', { class: 'muted small', 'data-testid': `waiting-${m.id}` }, `${c.waiting} new ${m.id === 'listen' ? 'to your ear ' : `word${c.waiting === 1 ? '' : 's'} `}once these reviews are done`) : null,
      todayLine(m.id)));
  }
  screen.append(tiles);

}

/** How far along a mode is overall: "745/746 passed by sight" over a thin bar. */
function progress({ done, total, label, testid, note }) {
  return h('div', { class: 'progress' },
    h('p', { class: 'small' }, h('strong', { 'data-testid': testid }, `${done}/${total}`), ` ${label}`),
    h('div', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: `width:${total ? (100 * done) / total : 0}%` })),
    note ? h('p', { class: 'muted small' }, note) : null);
}

// screens/home.js — home screen: empty state with import / HSK quick-start, or the mode
// tiles (read words / hear words / hear sentences) with due · new counts and overall progress. PLAN §5.2.

import { h, hskLabel, hskLevels } from '../util.js';

export const MODES = [
  { id: 'words', label: 'Read words', zh: '词' },
  { id: 'listen', label: 'Hear words', zh: '听' },
  { id: 'sentences', label: 'Hear sentences', zh: '句' },
];

const ARROW = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v9M2.5 7 6 10.5 9.5 7"/></svg>';

/** Joins a card to the next: passing a word by sight unlocks hearing it, and by ear its sentences. */
function unlocksLink() {
  const label = h('span', { class: 'tile-link-label' }, 'unlocks');
  label.insertAdjacentHTML('beforeend', ARROW);
  return h('div', { class: 'tile-link', 'data-testid': 'unlocks-link' }, label);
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
  const totals = {
    words: { done: stats.hsk.read, total: stats.hsk.total, extra: stats.hsk.extra, label: 'HSK words', testid: 'stat-sight' },
    listen: { done: stats.listen.passed, total: stats.listen.total, label: 'sight words passed by ear', testid: 'stat-listen' },
    sentences: { done: stats.sentencesUnlocked, total: stats.sentencesTotal, label: 'unlocked', testid: 'stat-sentences' },
  };

  const tiles = h('section', { class: 'tiles', 'aria-label': 'Study modes' });
  for (const m of MODES) {
    if (m !== MODES[0]) tiles.append(unlocksLink());
    const c = stats[m.id];
    const empty = c.due + c.new === 0;
    tiles.append(h('div', { class: 'tile', 'data-testid': `tile-${m.id}` },
      h('div', { class: 'tile-head' },
        h('span', { class: 'tile-zh', lang: 'zh-Hans', 'aria-hidden': 'true' }, m.zh),
        h('div', { class: 'grow' },
          // Stretched over the whole card by CSS, so a tap anywhere on it starts the mode.
          h('h2', {}, h('button', {
            class: 'tile-start', type: 'button', 'data-testid': `start-${m.id}`,
            'aria-label': `Start ${m.label}`,
            // The tap is a user gesture: unlock audio synchronously so autoplay works on mobile.
            onclick: () => { app.player.unlock(); app.navigate(`#/study/${m.id}`); },
          }, m.label)),
          // Only reading shows its schedule; the other two just show how far along they are.
          m.id !== 'words' ? null : h('p', { class: 'counts' },
            h('span', { class: 'due', 'data-testid': `due-${m.id}` }, String(c.due)), c.waiting ? ' due, then ' : ' due · ',
            h('span', { class: 'new', 'data-testid': `new-${m.id}` }, String(c.new || c.waiting || 0)), ' new',
            c.newLevels?.length ? ` (${hskLevels(c.newLevels)})` : null)),
        h('span', { class: 'tile-go', 'aria-hidden': 'true' }, empty && m.id === 'words' ? h('span', { class: 'small' }, 'Extra') : null, '›')),
      progress(totals[m.id]),
      m.id === 'words' ? levelBars(stats.hsk.levels) : null));
  }
  screen.append(tiles);
}

/** One thin bar per HSK level: its words passed by sight, as a count and a share. */
function levelBars(levels) {
  return h('div', { class: 'levels', 'data-testid': 'hsk-levels' }, levels.map(({ level, read, total }) => {
    const pct = (100 * read) / total;
    return h('div', { class: 'level' },
      h('span', {}, hskLabel(level)),
      h('div', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: `width:${pct}%` })),
      h('span', { class: 'level-count' }, `${read.toLocaleString('en')}/${total.toLocaleString('en')}`),
      h('strong', {}, read && pct < 1 ? '<1%' : `${Math.floor(pct)}%`));
  }));
}

/** How far along a mode is overall: "597/10,902 HSK words + 148 extra" over a thin bar. */
function progress({ done, total, extra = 0, label, testid }) {
  const width = (n) => `width:${total ? (100 * n) / total : 0}%`;
  return h('div', { class: 'progress' },
    h('p', { class: 'small' }, h('strong', { 'data-testid': testid }, `${done.toLocaleString('en')}/${total.toLocaleString('en')}`), ` ${label}`,
      extra ? [' + ', h('strong', { 'data-testid': `${testid}-extra` }, extra.toLocaleString('en')), ' extra'] : null),
    h('div', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: width(done) }), extra ? h('span', { class: 'extra', style: width(extra) }) : null));
}

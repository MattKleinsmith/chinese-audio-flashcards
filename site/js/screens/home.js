// screens/home.js — home screen: empty state with import / HSK quick-start, or the mode
// tiles (read words / hear words / hear sentences) with due · new counts and overall progress. PLAN §5.2.

import { h, hskLabel } from '../util.js';

export const MODES = [
  { id: 'listen', label: 'Words', zh: '词' },
  { id: 'sentences', label: 'Sentences', zh: '句' },
];

const ARROW = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v9M2.5 7 6 10.5 9.5 7"/></svg>';

/** Joins Words to Sentences: passing words by ear unlocks the sentences made of them. */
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
  const tiles = h('section', { class: 'tiles', 'aria-label': 'Study modes' });
  for (const m of MODES) {
    if (m !== MODES[0]) tiles.append(unlocksLink());
    tiles.append(h('div', { class: 'tile', 'data-testid': `tile-${m.id}` },
      h('div', { class: 'tile-head' },
        h('span', { class: 'tile-zh', lang: 'zh-Hans', 'aria-hidden': 'true' }, m.zh),
        // Stretched over the whole card by CSS, so a tap anywhere on it starts the mode.
        h('h2', { class: 'grow' }, h('button', {
          class: 'tile-start', type: 'button', 'data-testid': `start-${m.id}`,
          'aria-label': `Start ${m.label}`,
          // The tap is a user gesture: unlock audio synchronously so autoplay works on mobile.
          onclick: () => { app.player.unlock(); app.navigate(`#/study/${m.id}`); },
        }, m.label)),
        h('span', { class: 'tile-go', 'aria-hidden': 'true' }, '›')),
      ...(m.id === 'listen' ? wordProgress(stats.words) : [
        h('p', { class: 'small' }, h('strong', { 'data-testid': 'stat-sentences' }, `${num(stats.sentencesUnlocked)}/${num(stats.sentencesTotal)}`), ' unlocked'),
        bar(stats.sentencesTotal, stats.sentencesUnlocked)])));
  }
  screen.append(tiles);
}

const num = (n) => n.toLocaleString('en');

/** A thin bar: passed by ear, then (lighter) known by sight but not yet by ear, out of the total. */
function bar(total, ear, sight = 0) {
  const part = (n, cls) => (n ? h('span', { class: cls, style: `width:${(100 * n) / total}%` }) : null);
  return h('div', { class: 'bar', 'aria-hidden': 'true' }, part(ear, 'ear'), part(sight, 'sight'));
}

/** All words, "46 by ear + 699 by sight / 11,051", then the same for each level: ear out of total. */
function wordProgress({ ear, sight, total, levels }) {
  return [
    h('p', { class: 'small legend' },
      h('strong', { class: 'ear', 'data-testid': 'stat-ear' }, num(ear)), ' by ear + ',
      h('strong', { class: 'sight', 'data-testid': 'stat-sight' }, num(sight)), ' by sight / ',
      h('strong', { 'data-testid': 'stat-words' }, num(total))),
    bar(total, ear, sight),
    h('div', { class: 'levels', 'data-testid': 'word-levels' }, levels.map((l) => {
      const pct = (100 * l.ear) / l.total;
      return h('div', { class: 'level' },
        h('span', {}, l.level ? hskLabel(l.level) : 'Extra'),
        bar(l.total, l.ear, l.sight),
        h('span', { class: 'level-count' }, `${num(l.ear)}/${num(l.total)}`),
        h('strong', {}, l.ear && pct < 1 ? '<1%' : `${Math.floor(pct)}%`));
    })),
  ];
}

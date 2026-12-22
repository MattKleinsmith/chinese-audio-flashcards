// screens/home.js — home screen: empty state with import / HSK quick-start, or the mode
// tiles (read words / hear words / hear sentences) with due · new counts and small vocab stats. PLAN §5.2.

import { h, relTime } from '../util.js';
import { summariseReviews } from './activity.js';

export const MODES = [
  { id: 'words', label: 'Read words', zh: '词', hint: 'See a word, recall its sound, then its meaning' },
  { id: 'listen', label: 'Hear words', zh: '听', hint: 'Hear a word you can read' },
  { id: 'sentences', label: 'Hear sentences', zh: '句', hint: 'Made of words you passed by ear' },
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
        h('div', {},
          h('h2', {}, m.label),
          h('p', { class: 'muted small' }, m.hint))),
      h('p', { class: 'counts' },
        h('span', { class: 'due', 'data-testid': `due-${m.id}` }, String(c.due)), ' due · ',
        h('span', { class: 'new', 'data-testid': `new-${m.id}` }, String(c.new)), ' new'),
      c.waiting ? h('p', { class: 'muted small', 'data-testid': `waiting-${m.id}` }, `${c.waiting} new ${m.id === 'listen' ? 'to your ear ' : `word${c.waiting === 1 ? '' : 's'} `}once these reviews are done`) : null,
      todayLine(m.id),
      h('button', {
        class: `btn ${empty ? '' : 'primary'} block`, type: 'button', 'data-testid': `start-${m.id}`,
        'aria-label': `Start ${m.label}`,
        // The tap is a user gesture: unlock audio synchronously so autoplay works on mobile.
        onclick: () => {
          app.player.unlock();
          try { localStorage.setItem('clf-last-mode', m.id); } catch { /* ignore */ }
          app.navigate(`#/study/${m.id}`);
        },
      }, empty ? 'Study extra' : 'Start')));
  }
  screen.append(tiles);

  screen.append(h('section', { class: 'stats', 'aria-label': 'Stats' },
    stat(`${stats.wordsRead}/${state.vocab.size}`, 'passed by sight', 'stat-sight'),
    stat(`${stats.listen.passed}/${stats.listen.total}`, 'passed by ear', 'stat-listen'),
    stat(`${stats.sentencesUnlocked}/${stats.sentencesTotal}`, 'sentences unlocked', 'stat-sentences')));
  if (stats.wordsNoAudio) {
    screen.append(h('p', { class: 'muted small', 'data-testid': 'no-audio-note' }, `${stats.wordsNoAudio} of your words have no recording, so they can’t be tested by ear.`));
  }

  screen.append(h('div', { class: 'row gap' },
    h('a', { class: 'btn', href: '#/import', 'aria-label': 'Import more words' }, '+ Import words'),
    h('a', { class: 'btn', href: '#/vocab', 'aria-label': 'View vocabulary' }, 'Vocabulary')));

  if (stats.sentencesUnlocked === 0 && app.data.sentences.length) {
    screen.append(h('p', { class: 'muted small' },
      'No sentences unlocked yet. Each one unlocks once you have passed all its words in Hear words.'));
  }
}

function stat(n, label, testid) {
  return h('div', { class: 'stat' }, h('strong', { 'data-testid': testid }, String(n)), h('span', { class: 'muted small' }, label));
}

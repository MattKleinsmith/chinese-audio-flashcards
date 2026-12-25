// screens/settings.js — study settings, theme, backup/restore, danger zone and About
// (audio sources with licences and links, app version, data build date). PLAN §5.8.

import { h, hskLabel, downloadJSON, ymd, readFileText, plural } from '../util.js';
import { RATES, normaliseRate } from '../audio.js';
import { reportedClips } from '../queue.js';
import { screenReport } from '../screen.js';

function toggle(app, key, label, hint) {
  const input = h('input', {
    type: 'checkbox', id: `set-${key}`, 'data-testid': `set-${key}`, checked: !!app.state.settings[key], role: 'switch', 'aria-label': label,
    onchange: () => app.state.setSetting(key, input.checked),
  });
  return h('label', { class: 'setting', for: `set-${key}` }, h('span', {}, label, hint ? h('small', { class: 'muted' }, hint) : null), input);
}

function select(app, key, label, options, { hint, parse = Number, onChange } = {}) {
  const current = String(app.state.settings[key]);
  const sel = h('select', {
    id: `set-${key}`, 'data-testid': `set-${key}`, 'aria-label': label,
    onchange: async () => { await app.state.setSetting(key, parse(sel.value)); if (onChange) onChange(parse(sel.value)); },
  }, options.map(([value, text]) => h('option', { value: String(value), selected: String(value) === current }, text)));
  return h('label', { class: 'setting', for: `set-${key}` }, h('span', {}, label, hint ? h('small', { class: 'muted' }, hint) : null), sel);
}

function number(app, key, label, min, max, hint) {
  const input = h('input', {
    type: 'number', inputmode: 'numeric', id: `set-${key}`, 'data-testid': `set-${key}`, min: String(min), max: String(max),
    value: String(app.state.settings[key]), 'aria-label': label,
    onchange: () => {
      const v = Math.max(min, Math.min(max, Math.round(Number(input.value) || 0)));
      input.value = String(v);
      app.state.setSetting(key, v);
    },
  });
  return h('label', { class: 'setting', for: `set-${key}` }, h('span', {}, label, hint ? h('small', { class: 'muted' }, hint) : null), input);
}

function themeSelect() {
  let current = 'auto';
  try { current = localStorage.getItem('clf-theme') || 'auto'; } catch { /* ignore */ }
  const sel = h('select', {
    id: 'set-theme', 'aria-label': 'Theme',
    onchange: () => {
      const v = sel.value;
      try { if (v === 'auto') localStorage.removeItem('clf-theme'); else localStorage.setItem('clf-theme', v); } catch { /* ignore */ }
      if (v === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = v;
    },
  }, [['auto', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([v, t]) => h('option', { value: v, selected: v === current }, t)));
  return h('label', { class: 'setting', for: 'set-theme' }, h('span', {}, 'Theme'), sel);
}

/** Clips reported as bad, as text to send on: the reports themselves stay in this browser. */
function reportedAudio(app) {
  const list = reportedClips(app.state.suspendedClips, app.data.words, app.data.sentences);
  if (!list.length) return null;
  const text = `Bad audio in the flashcards app:\n${list.map((r) => `${r.text} (${r.key})`).join('\n')}`;
  return h('section', { class: 'card', 'data-testid': 'reported-audio' },
    h('h2', {}, 'Reported audio'),
    h('p', { class: 'muted small' }, `${plural(list.length, 'clip')} no longer played on this device. Send the list to whoever maintains the app to have them fixed.`),
    h('p', { lang: 'zh-Hans' }, [...new Set(list.map((r) => r.text))].join('、')),
    h('button', {
      class: 'btn primary', type: 'button', 'data-testid': 'send-reports',
      onclick: async () => {
        if (navigator.share) {
          try { await navigator.share({ text }); return; } catch (err) { if (err.name === 'AbortError') return; }
        }
        try { await navigator.clipboard.writeText(text); app.toast('List copied'); } catch { app.toast('Could not copy the list'); }
      },
    }, navigator.share ? 'Send list' : 'Copy list'));
}

export function render(root, app) {
  const { state, data } = app;
  const m = data.manifest || {};
  const hours = Array.from({ length: 13 }, (_, i) => [i, i === 0 ? 'Midnight' : i === 12 ? 'Noon' : `${i} am`]);

  const restoreInput = h('input', {
    type: 'file', accept: '.json,application/json', id: 'restore-file', 'data-testid': 'restore-file', hidden: true, 'aria-label': 'Choose backup file',
    onchange: async () => {
      const file = restoreInput.files[0];
      restoreInput.value = '';
      if (!file) return;
      let dump;
      try { dump = JSON.parse(await readFileText(file)); } catch { app.toast('That file is not valid JSON'); return; }
      const n = Array.isArray(dump?.vocab) ? dump.vocab.length : 0;
      if (!confirm(`Replace ALL current data with this backup (${plural(n, 'word')}, ${plural((dump.reviews || []).length, 'review')})?`)) return;
      try {
        await state.restoreAll(dump);
        app.player.setRate(normaliseRate(state.settings.rate));
        app.toast(`Restored ${plural(state.vocab.size, 'word')}`);
        app.navigate('#/');
      } catch (err) { app.toast(`Restore failed: ${err.message}`); }
    },
  });

  const sources = (m.sources || []).map((s) => h('li', {},
    h('a', { href: s.url, target: '_blank', rel: 'noopener' }, s.name || s.id),
    ` — ${s.license || 'licence unknown'}`,
    s.kind === 'word' || s.kind === 'sentence' ? h('span', { class: 'muted small' }, ` · ${s.kind} audio`) : null,
    s.synthetic ? h('span', { class: 'badge' }, 'TTS') : null));
  const hasCedict = (m.sources || []).some((s) => /cedict/i.test(`${s.id} ${s.name}`));

  root.append(h('div', { class: 'screen settings' },
    h('h1', {}, 'Settings'),

    h('section', { class: 'card' },
      h('h2', {}, 'Study'),
      toggle(app, 'autoplay', 'Autoplay audio', 'Listening cards play when they appear, and words again with the answer; reading cards when the pinyin is shown'),
      select(app, 'rate', 'Sentence speed', RATES.map((r) => [r, r === 1 ? '1× (natural speed)' : `${r}× — pitch preserved`]), {
        parse: (v) => normaliseRate(v), onChange: (v) => app.player.setRate(v),
      }),
      toggle(app, 'showPinyin', 'Show pinyin on sentences', 'Also switchable on each card; tone colours follow it. Word answers always show it'),
      toggle(app, 'showSpacing', 'Show word spacing in sentences', 'Also switchable on each card; Chinese is normally written without spaces'),
      toggle(app, 'toneColors', 'Tone colours'),
      toggle(app, 'showTraditional', 'Show traditional characters'),
      toggle(app, 'showTranslation', 'Show machine translation of sentences', 'Also switchable on each card; word meanings are from CC-CEDICT'),
      select(app, 'threshold', 'Words not yet passed by ear, per sentence', [[0, '0 (only passed words)'], [1, '1'], [2, '2']]),
      number(app, 'newWords', 'New words per day', 0, 500, 'Shown once all due words are reviewed. Picks words that unlock sentences, lowest HSK level first'),
      select(app, 'newWordLevel', 'New words start at', [1, 2, 3, 4, 5, 6, 7].map((n) => [n, hskLabel(n)]), { hint: 'Levels follow the November 2025 HSK 3.0 syllabus' }),
      number(app, 'newListening', 'New words to hear per day', 0, 500, 'Words you can read, tested by ear. Tracked separately from reading'),
      number(app, 'newSentences', 'New sentences per day', 0, 500),
      number(app, 'sessionSize', 'Cards per session', 1, 500),
      select(app, 'dayStart', 'Day starts at', hours),
      themeSelect()),

    reportedAudio(app),

    h('section', { class: 'card' },
      h('h2', {}, 'Backup'),
      h('p', { class: 'muted small' }, 'Everything lives in this browser only. Export a backup now and then, especially before clearing site data.'),
      h('div', { class: 'row gap wrap' },
        h('button', {
          class: 'btn primary', type: 'button', 'data-testid': 'export-backup', 'aria-label': 'Export everything',
          onclick: async () => downloadJSON(await state.exportAll(), `clf-backup-${ymd()}.json`),
        }, 'Export everything'),
        h('label', { class: 'btn', for: 'restore-file', 'data-testid': 'restore-btn', 'aria-label': 'Restore from backup' }, 'Restore…', restoreInput))),

    h('section', { class: 'card' },
      h('h2', {}, 'Local data & activity'),
      h('p', { class: 'muted small' }, 'See what is stored in this browser, how big it is, and your recent reviews. Useful to confirm your progress is still here.'),
      h('a', { class: 'btn block', href: '#/activity', 'data-testid': 'open-activity', 'aria-label': 'Open local data and activity' }, 'Local data & activity')),

    h('section', { class: 'card danger' },
      h('h2', {}, 'Danger zone'),
      h('div', { class: 'row gap wrap' },
        h('button', {
          class: 'btn warn', type: 'button', 'data-testid': 'reset-srs', 'aria-label': 'Reset SRS progress',
          onclick: async () => {
            if (!confirm('Reset all review progress? Your vocab is kept.')) return;
            await state.resetSRS();
            app.toast('Progress reset');
          },
        }, 'Reset SRS progress'),
        h('button', {
          class: 'btn warn', type: 'button', 'data-testid': 'delete-all', 'aria-label': 'Delete all data',
          onclick: async () => {
            if (!confirm('Delete ALL data (vocab, progress, settings)? This cannot be undone.')) return;
            await state.deleteAll();
            try { localStorage.removeItem('clf-theme'); localStorage.removeItem('clf-last-mode'); } catch { /* ignore */ }
            delete document.documentElement.dataset.theme;
            app.toast('All data deleted');
            app.navigate('#/');
          },
        }, 'Delete all data'))),

    h('section', { class: 'card about', 'data-testid': 'about' },
      h('h2', {}, 'About'),
      h('p', {}, 'Listening Cards (听力卡): listening reps on the Chinese words you already know. Real human recordings; the few words without one use a machine voice, marked on the card.'),
      h('h3', {}, 'Audio and data sources'),
      h('ul', { class: 'sources', 'data-testid': 'about-sources' }, sources,
        hasCedict ? null : h('li', {}, h('a', { href: 'https://www.mdbg.net/chinese/dictionary?page=cc-cedict', target: '_blank', rel: 'noopener' }, 'CC-CEDICT'), ' — CC BY-SA 4.0 · definitions')),
      h('p', { class: 'muted small' }, 'CC BY-SA recordings are used with attribution; see each source for its licence terms.'),
      h('dl', { class: 'facts' },
        h('dt', {}, 'App version'), h('dd', { 'data-testid': 'app-version' }, app.buildSha),
        h('dt', {}, 'Site version'), h('dd', { 'data-testid': 'site-version' }, siteVersionText()),
        h('dt', {}, 'Audio bundle built'), h('dd', {}, m.builtAt ? new Date(m.builtAt).toLocaleString() : 'unknown'),
        h('dt', {}, 'Bundle'), h('dd', {}, `${plural(data.words.length, 'word')} · ${plural(data.sentences.length, 'sentence')}`),
        h('dt', {}, 'Screen'), h('dd', { 'data-testid': 'screen-report' }, screenReport()),
        h('dt', {}, 'Storage'), h('dd', {}, state.db.mode === 'idb' ? 'IndexedDB (this browser)' : 'Memory only — not saved')),
      h('div', { class: 'row gap wrap' },
        h('button', {
          class: 'btn', type: 'button', 'data-testid': 'reload-app', 'aria-label': 'Reload the app to get the latest version',
          onclick: () => { app.toast('Reloading…', { ms: 1500 }); app.refresh(); },
        }, 'Reload app'),
        h('button', {
          class: 'btn', type: 'button', 'data-testid': 'check-update', 'aria-label': 'Check for a new version',
          onclick: async () => {
            const r = app.checkForUpdate ? await app.checkForUpdate() : { status: 'unknown' };
            app.toast(r.status === 'changed' ? 'New version found' : r.status === 'offline' ? 'Could not reach the site' : 'You have the latest version');
          },
        }, 'Check for updates')),
      h('p', { class: 'muted small' }, 'A home-screen app resumes where it left off and may keep an old version for a while. The app checks for a new version each time it comes to the foreground and reloads when you are not mid-session. In the home-screen app you can also pull down to refresh.'),
      h('p', { class: 'small' }, h('a', { href: 'https://github.com/mattkleinsmith/chinese-audio-flashcards', target: '_blank', rel: 'noopener' }, 'Source code on GitHub')))));
}

function siteVersionText() {
  const v = typeof window !== 'undefined' && window.__clf?.app?.siteVersion ? window.__clf.app.siteVersion() : null;
  if (!v) return 'unknown';
  return v.modified ? new Date(v.modified).toLocaleString() : v.etag || 'unknown';
}

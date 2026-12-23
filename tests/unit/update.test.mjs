import { test } from 'node:test';
import assert from 'node:assert/strict';
import { versionChanged, safeToAutoReload } from '../../site/js/update.js';
import { pullDistance } from '../../site/js/pull.js';
import { maxAppHeight } from '../../site/js/screen.js';

test('maxAppHeight: the physical screen, less the status bar when the page starts below it', () => {
  assert.deepEqual([maxAppHeight(874, 0), maxAppHeight(874, 62), maxAppHeight(667, 0)], [820, 874, 647]);
});

test('pullDistance follows the finger with resistance, never upwards, and stops', () => {
  assert.deepEqual([-20, 0, 100, 1000].map(pullDistance), [0, 0, 50, 110]);
});

test('versionChanged', () => {
  assert.equal(versionChanged('"a"', '"b"'), true);
  assert.equal(versionChanged('"a"', '"a"'), false);
  assert.equal(versionChanged('', '"a"'), false, 'unknown previous never triggers');
  assert.equal(versionChanged('"a"', ''), false, 'missing header never triggers');
});

test('safeToAutoReload', () => {
  assert.equal(safeToAutoReload('#/'), true);
  assert.equal(safeToAutoReload(''), true);
  assert.equal(safeToAutoReload('#/settings'), true);
  assert.equal(safeToAutoReload('#/study/sentences'), false);
});

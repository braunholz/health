// B85: coach.json runBest and the compact best_efforts the webhook keeps for runs. SYNTHETIC data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runBestFrom, compactBestEfforts } from '../src/model/run_best.js';

const be = (n, s) => ({ name: n, distance: 1, elapsed_time: s, moving_time: s - 5, start_index: 1, segment: null });

test('runBestFrom: the 3 fastest per distance, sorted by date, unknown names and bad times ignored', () => {
  const rows = [
    { date: '2026-05-01', best_efforts: JSON.stringify([be('5k', 1300), be('1k', 240), be('10k', 2800)]) },
    { date: '2026-06-01', best_efforts: [be('5k', 1250), be('Half-Marathon', 6300)] },
    { date: '2026-07-01', best_efforts: [be('5k', 1280), be('5k', 0), be('Marathon', 13900.5)] },
    { date: '2026-08-01', best_efforts: [be('5k', 1350)] },
    { date: '2026-09-01', best_efforts: 'not json' },
  ];
  assert.deepEqual(runBestFrom(rows), [
    ['2026-05-01', '5k', 1300], ['2026-05-01', '10k', 2800], ['2026-06-01', '5k', 1250], ['2026-06-01', 'hm', 6300], ['2026-07-01', '5k', 1280]]);
});

test('compactBestEfforts: runs only, the four race distances, name / distance / times only', () => {
  const a = { sport_type: 'Run', best_efforts: [be('400m', 80), be('5k', 1300), be('Half-Marathon', 6300)] };
  assert.deepEqual(compactBestEfforts(a), [{ name: '5k', distance: 1, elapsed_time: 1300, moving_time: 1295 },
    { name: 'Half-Marathon', distance: 1, elapsed_time: 6300, moving_time: 6295 }]);
  assert.equal(compactBestEfforts({ sport_type: 'Ride', best_efforts: [be('5k', 1)] }), null);
  assert.equal(compactBestEfforts({ sport_type: 'Run', best_efforts: [be('1k', 200)] }), null);
});

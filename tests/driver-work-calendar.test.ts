import assert from 'node:assert/strict';
import test from 'node:test';
import { nextDriverWorkday } from '../src/lib/driver-work-calendar';

test('next weekday skips the weekend', () => {
  assert.equal(nextDriverWorkday('2026-11-27', {
    weekdays: [1, 2, 3, 4, 5], exceptions: [],
  }), '2026-11-30');
});

test('holiday overrides the weekly pattern', () => {
  assert.equal(nextDriverWorkday('2026-11-27', {
    weekdays: [1, 2, 3, 4, 5],
    exceptions: [{ date: '2026-11-30', working: false, reason: 'feriado' }],
  }), '2026-12-01');
});

test('extraordinary workday overrides a day off', () => {
  assert.equal(nextDriverWorkday('2026-11-27', {
    weekdays: [1, 2, 3, 4, 5],
    exceptions: [{ date: '2026-11-28', working: true, reason: 'plantao' }],
  }), '2026-11-28');
});

test('missing calendar refuses arbitrary transfer date', () => {
  assert.equal(nextDriverWorkday('2026-11-27', null), null);
  assert.equal(nextDriverWorkday('2026-11-27', { weekdays: [], exceptions: [] }), null);
});

test('does not accept invalid base dates', () => {
  assert.equal(nextDriverWorkday('2026-02-31', {
    weekdays: [1, 2, 3, 4, 5], exceptions: [],
  }), null);
});

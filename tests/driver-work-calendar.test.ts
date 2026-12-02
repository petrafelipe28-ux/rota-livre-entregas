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


test('ISO Sunday is 7, not 0 as in the old PostgreSQL draft', () => {
  assert.equal(nextDriverWorkday('2026-12-05', {
    weekdays: [7], exceptions: [],
  }), '2026-12-06');
  assert.equal(nextDriverWorkday('2026-12-05', {
    weekdays: [1], exceptions: [],
  }), '2026-12-07');
});

test('Sunday holiday is skipped; a Sunday extraordinary shift takes precedence', () => {
  const calendar = { weekdays: [7], exceptions: [
    { date: '2026-12-06', working: false, reason: 'Feriado' },
    { date: '2026-12-07', working: true, reason: 'Plantão extraordinário' },
  ] };
  assert.equal(nextDriverWorkday('2026-12-05', calendar), '2026-12-07');
});

test('an explicit workday overrides an absent regular weekday', () => {
  assert.equal(nextDriverWorkday('2026-12-05', {
    weekdays: [1],
    exceptions: [{ date: '2026-12-06', working: true, reason: 'Plantão domingo' }],
  }), '2026-12-06');
});

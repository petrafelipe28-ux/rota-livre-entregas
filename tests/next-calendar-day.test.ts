import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextCalendarDay } from '../src/lib/next-calendar-day';

test('a próxima data é sempre o dia seguinte, inclusive fim de semana e virada de ano', () => {
  assert.equal(nextCalendarDay('2026-12-04'), '2026-12-05');
  assert.equal(nextCalendarDay('2026-12-31'), '2027-01-01');
  assert.equal(nextCalendarDay('2028-02-28'), '2028-02-29');
});

test('bloqueia datas inválidas', () => {
  for (const date of ['2026-02-30', '2026-13-01', '', '2026-1-1', '9999-12-31'])
    assert.throws(() => nextCalendarDay(date));
});

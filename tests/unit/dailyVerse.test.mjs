import test from 'node:test';
import assert from 'node:assert/strict';
import { DAILY_VERSES, dateKeyOf, dailyVerseFor } from '../../src/lib/dailyVerse.js';

test('daily verse list is non-empty and has no duplicates', () => {
  assert.ok(DAILY_VERSES.length >= 30);
  assert.equal(new Set(DAILY_VERSES).size, DAILY_VERSES.length);
});

test('dailyVerseFor is stable for the same local date', () => {
  const a = dailyVerseFor(new Date(2026, 11, 23, 8, 0, 0).getTime());
  const b = dailyVerseFor(new Date(2026, 11, 23, 21, 30, 0).getTime());
  assert.equal(a.ref, b.ref);
  assert.equal(a.dateKey, b.dateKey);
  assert.equal(a.dateKey, '2026-12-23');
});

test('dailyVerseFor changes across consecutive days and wraps', () => {
  const day1 = dailyVerseFor(new Date(2026, 0, 1, 9, 0, 0).getTime());
  const day2 = dailyVerseFor(new Date(2026, 0, 2, 9, 0, 0).getTime());
  assert.notEqual(day1.ref, day2.ref);
  // Every pick comes from the list.
  assert.ok(DAILY_VERSES.includes(day1.ref));
  assert.ok(DAILY_VERSES.includes(day2.ref));
});

test('dateKeyOf uses local calendar parts', () => {
  assert.equal(dateKeyOf(new Date(2026, 0, 5, 0, 5, 0).getTime()), '2026-01-05');
});

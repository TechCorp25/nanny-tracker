import test from 'node:test';
import assert from 'node:assert/strict';
import {DateTime} from 'luxon';
import {parseWeeklyAvailability, weeklyOpenings} from '../booking-availability.js';
import {TIME_ZONE} from '../lib.js';

test('recurring availability skips sessions crossing a Melbourne daylight-saving gap', () => {
  const weekly = parseWeeklyAvailability({
    days: [7], start: '01:00', end: '04:00', duration: 60, noticeHours: 24,
    standard: '20', short: '40', offFrom: '', offThrough: '',
  });
  const day = DateTime.fromISO('2026-10-04', {zone:TIME_ZONE});
  const openings = weeklyOpenings(weekly, day, day.toJSDate());
  assert.equal(openings.length, 16);
  assert.equal(DateTime.fromJSDate(openings[0].start, {zone:TIME_ZONE}).toFormat('HH:mm'), '03:00');
  assert.equal(openings[0].standardCents, 2000);
});

import {DateTime} from 'luxon';
import {TIME_ZONE, validDate, validTime, toCents} from './lib.js';

const weeksAhead = 6;
const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const today = () => DateTime.now().setZone(TIME_ZONE).startOf('day');

export function parseWeeklyAvailability(input) {
  const {days, start, end, duration, noticeHours, offFrom, offThrough} = input ?? {};
  if (!Array.isArray(days) || days.length > 7 || new Set(days).size !== days.length ||
      days.some(day => !Number.isInteger(day) || day < 1 || day > 7)) {
    throw Error('Choose valid weekdays.');
  }
  if (!days.length) return null;
  if (!validTime(start) || !validTime(end) || !Number.isInteger(duration) ||
      duration < 30 || minutes(end) - minutes(start) < duration) {
    throw Error('Enter working hours and a session length of at least 30 minutes that fits within them.');
  }
  if (!Number.isInteger(noticeHours) || noticeHours < 1 || noticeHours > 8760) {
    throw Error('Enter a short-notice threshold of 1 to 8,760 hours.');
  }
  if ((offFrom || offThrough) && (!validDate(offFrom) || !validDate(offThrough) || offThrough < offFrom)) {
    throw Error('Enter a valid start and end date for time off.');
  }
  return {days, start, end, duration, noticeHours, offFrom, offThrough,
    standardCents: toCents(input.standard), shortCents: toCents(input.short)};
}

function localTime(day, minute) {
  const hour = Math.floor(minute / 60), min = minute % 60;
  const time = day.set({hour, minute: min});
  return time.hour === hour && time.minute === min && time.getPossibleOffsets().length === 1 ? time : null;
}

export function weeklyOpenings(weekly, firstDay, now) {
  const openings = [];
  if (!weekly) return openings;
  for (let offset = 0; offset < weeksAhead * 7; offset++) {
    const day = firstDay.plus({days: offset});
    const iso = day.toISODate();
    if (!weekly.days.includes(day.weekday) || (iso >= weekly.offFrom && iso <= weekly.offThrough)) continue;
    for (let minute = minutes(weekly.start); minute + weekly.duration <= minutes(weekly.end); minute += weekly.duration) {
      const start = localTime(day, minute), end = localTime(day, minute + weekly.duration);
      if (!start || !end || start <= now || end.diff(start, 'minutes').minutes !== weekly.duration) continue;
      openings.push({
        start: start.toJSDate(), end: end.toJSDate(), status: 'available', source: 'weekly',
        noticeHours: weekly.noticeHours, standardCents: weekly.standardCents, shortCents: weekly.shortCents,
      });
    }
  }
  return openings;
}

export function createWeeklyAvailability(config, slots, client) {
  async function generate(weekly, day, session) {
    const now = new Date();
    const openings = weeklyOpenings(weekly, day, now);
    if (!openings.length) return;
    const existing = await slots.find({end: {$gt: now}, start: {$lt: openings.at(-1).end}}, {session}).toArray();
    const additional = openings.filter(opening => !existing.some(slot => opening.start < slot.end && opening.end > slot.start));
    if (additional.length) await slots.insertMany(additional, {session});
  }

  return {
    async ensure() {
      const day = today(), date = day.toISODate();
      const current = await config.findOne({_id: 'calendar'}, {projection: {weekly: 1, materializedFor: 1}});
      if (!current?.weekly || current.materializedFor === date) return;
      await client.withSession(session => session.withTransaction(async () => {
        const locked = await config.findOneAndUpdate(
          {_id: 'calendar', weekly: {$type: 'object'}, materializedFor: {$ne: date}},
          {$set: {materializedFor: date}, $inc: {revision: 1}},
          {session, returnDocument: 'after'},
        );
        if (!locked) return;
        await slots.deleteMany({source: 'weekly', status: 'available', start: {$lte: new Date()}}, {session});
        await generate(locked.weekly, day, session);
      }));
    },

    async save(weekly) {
      const day = today();
      await client.withSession(session => session.withTransaction(async () => {
        await config.updateOne({_id: 'calendar'}, {$set: {weekly, materializedFor: day.toISODate()}, $inc: {revision: 1}}, {session});
        await slots.deleteMany({source: 'weekly', status: 'available'}, {session});
        await generate(weekly, day, session);
      }));
    },
  };
}

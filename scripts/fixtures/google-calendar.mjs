import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const actualFetch = globalThis.fetch;
const events = new Map();
const calendars = [
  {id: 'test-primary', summary: 'Primary test calendar', primary: true},
  {id: 'test-personal', summary: 'Personal test calendar'},
];

globalThis.fetch = async (url, options) => {
  const request = new URL(url);
  if (request.origin === 'https://oauth2.googleapis.com') {
    assert.equal(request.pathname, '/token');
    const body = options.body;
    if (body.get('grant_type') === 'authorization_code') {
      const code = body.get('code');
      const revoked = code.startsWith('revoked:');
      assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), code.replace(/^revoked:/, ''));
      return Response.json({access_token: 'fake-access', expires_in: 3600, refresh_token: revoked ? 'revoked-refresh' : 'fake-refresh'});
    }
    if (body.get('refresh_token') === 'revoked-refresh') {
      return Response.json({error: 'invalid_grant'}, {status: 400});
    }
    assert.equal(body.get('refresh_token'), 'fake-refresh');
    return Response.json({access_token: 'fake-access', expires_in: 3600});
  }
  if (request.origin === 'https://www.googleapis.com') {
    assert.equal(options.headers.Authorization, 'Bearer fake-access');
    if (request.pathname.endsWith('/calendarList')) {
      if (request.searchParams.get('pageToken') === 'next') return Response.json({items: calendars.slice(1)});
      return Response.json({items: calendars.slice(0, 1), nextPageToken: 'next'});
    }
    if (request.pathname === '/calendar/v3/calendars') {
      const calendar = JSON.parse(options.body);
      assert.equal(calendar.summary, 'Care Ledger Bookings');
      const created = {...calendar, id:'test-bookings'};
      calendars.push(created);
      return Response.json(created);
    }
    const eventPath = '/calendar/v3/calendars/test-bookings/events';
    if (request.pathname === eventPath) {
      const event = JSON.parse(options.body);
      assert.equal(event.summary, 'Care booking');
      assert.equal(event.visibility, 'private');
      assert.deepEqual(Object.keys(event).sort(), ['end','id','start','summary','visibility']);
      assert.ok(!events.has(event.id), 'a synced booking must not be inserted twice');
      events.set(event.id, event);
      return Response.json(event);
    }
    if (request.pathname.startsWith(eventPath+'/')) {
      const event = events.get(request.pathname.slice(eventPath.length+1));
      return event ? Response.json(event) : Response.json({}, {status:404});
    }
    assert.equal(request.pathname, '/calendar/v3/freeBusy');
    const {items, timeMin, timeMax} = JSON.parse(options.body);
    const busy = {start: process.env.PORTAL_TEST_BUSY_START, end: process.env.PORTAL_TEST_BUSY_END};
    if (items.some(({id}) => !calendars.some(calendar => calendar.id === id))) {
      return Response.json({error: 'unexpected calendar'}, {status: 400});
    }
    if (Date.parse(timeMax) > Date.parse(process.env.PORTAL_TEST_BUSY_END)) {
      return Response.json({error: 'temporary test outage'}, {status: 503});
    }
    return Response.json({calendars: Object.fromEntries(items.map(({id}) => [
      id, {busy: id === 'test-personal' && busy.start < timeMax && busy.end > timeMin ? [busy] : []},
    ]))});
  }
  if (request.hostname === '127.0.0.1') return actualFetch(url, options);
  throw Error('Unexpected outbound request in portal tests');
};

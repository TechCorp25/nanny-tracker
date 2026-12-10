import {createCipheriv, createDecipheriv, createHash, randomBytes} from 'node:crypto';

const callbackPath = '/portal-api/manage/google/callback';
const googleApi = 'https://www.googleapis.com/calendar/v3';
const writeScope = 'https://www.googleapis.com/auth/calendar.app.created';
const scopes = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events.freebusy',
  writeScope,
];
const digest = value => createHash('sha256').update(value).digest('hex');

class CalendarError extends Error {
  constructor(message, status = 503) {
    super(message);
    this.status = status;
  }
}

function configuration(env) {
  const {
    GOOGLE_CALENDAR_CLIENT_ID: clientId,
    GOOGLE_CALENDAR_CLIENT_SECRET: clientSecret,
    GOOGLE_CALENDAR_REDIRECT_URI: redirectUri,
    GOOGLE_CALENDAR_TOKEN_KEY: key,
  } = env;
  if (!clientId || !clientSecret || !/^[0-9a-f]{64}$/i.test(key ?? '')) return null;
  try {
    const url = new URL(redirectUri);
    const local = env.NODE_ENV !== 'production' && url.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !local) || url.pathname !== callbackPath ||
        url.search || url.hash || url.username || url.password) return null;
    return {clientId, clientSecret, redirectUri, key: Buffer.from(key, 'hex')};
  } catch {
    return null;
  }
}

function encrypt(token, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return {iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), ciphertext: ciphertext.toString('hex')};
}

function decrypt({iv, tag, ciphertext}, key) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'hex')), decipher.final()]).toString('utf8');
}

export async function createGoogleCalendar(db, env = process.env) {
  const config = configuration(env);
  const states = db.collection('googleCalendarAuthorizations');
  const connections = db.collection('googleCalendarConnections');
  const connectionId = 'carer';
  if (config) await states.createIndex({expiresAt: 1}, {expireAfterSeconds: 0});
  let cachedToken;

  async function googleRequest(url, options, allowedStatuses = []) {
    let response;
    try {
      response = await fetch(url, {...options, redirect: 'error', signal: AbortSignal.timeout(6000)});
    } catch {
      throw new CalendarError('Google Calendar could not be reached. Try again shortly.');
    }
    if (response.status === 204) return null;
    if (allowedStatuses.includes(response.status)) return {httpStatus: response.status};
    const data = await response.json().catch(() => null);
    if (data?.error === 'invalid_grant' || response.status === 401) {
      cachedToken = undefined;
      throw new CalendarError('Google Calendar access expired. Reconnect your Google account.', 409);
    }
    if (!response.ok || !data) throw new CalendarError('Google Calendar could not complete this request.');
    return data;
  }

  async function tokenRequest(clientId, clientSecret, fields) {
    if (!clientId || !clientSecret) throw new CalendarError('Google Calendar setup is incomplete.');
    const result = await googleRequest('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({client_id: clientId, client_secret: clientSecret, ...fields}),
    });
    if (typeof result.access_token !== 'string' || !result.access_token) {
      throw new CalendarError('Google Calendar did not provide access.');
    }
    return result;
  }

  async function accessToken(refreshToken, clientId, clientSecret) {
    const cacheKey = digest(refreshToken);
    if (cachedToken?.key === cacheKey && cachedToken.expires > Date.now()) return cachedToken.value;
    const result = await tokenRequest(clientId, clientSecret, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
    cachedToken = {key: cacheKey, value: result.access_token, expires: Date.now() + (Number(result.expires_in) - 60) * 1000};
    return result.access_token;
  }

  function tokenFor(connection) {
    if (!config) throw new CalendarError('Google Calendar setup is incomplete.');
    let refreshToken;
    try {
      refreshToken = decrypt(connection.token, config.key);
    } catch {
      throw new CalendarError('Stored Google Calendar access could not be read. Reconnect your Google account.', 409);
    }
    return accessToken(refreshToken, config.clientId, config.clientSecret);
  }

  async function busyPeriods(token, ids, start, end) {
    const response = await googleRequest(googleApi + '/freeBusy', {
      method: 'POST',
      headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
      body: JSON.stringify({timeMin: start.toISOString(), timeMax: end.toISOString(), items: ids.map(id => ({id}))}),
    });
    return ids.flatMap(id => {
      const result = response.calendars?.[id];
      if (!Array.isArray(result?.busy) || result.errors?.length) {
        throw new CalendarError('A selected Google calendar could not be checked. Review the calendar selection.');
      }
      return result.busy.map(period => {
        const start = Date.parse(period.start), end = Date.parse(period.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
          throw new CalendarError('Google returned an unreadable busy time.');
        }
        return {start, end};
      });
    });
  }

  async function listCalendars(token, includeDescription = false) {
    const calendars = [];
    let pageToken;
    do {
      const params = new URLSearchParams({maxResults: '250', fields: 'nextPageToken,items(id,summary,summaryOverride,primary,deleted'+(includeDescription?',description':'')+')'});
      if (pageToken) params.set('pageToken', pageToken);
      const page = await googleRequest(googleApi + '/users/me/calendarList?' + params, {
        headers: {Authorization: 'Bearer ' + token},
      });
      calendars.push(...(page.items ?? []).filter(calendar => !calendar.deleted && calendar.id).map(calendar => ({
        id: calendar.id,
        label: calendar.summaryOverride || calendar.summary || calendar.id,
        primary: Boolean(calendar.primary),
        ...(includeDescription ? {description: calendar.description} : {}),
      })));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return calendars;
  }

  async function readableWindow(token, ids) {
    const now = Date.now();
    await busyPeriods(token, ids, new Date(now), new Date(now + 86400000));
  }

  async function bookingCalendar(connection, token) {
    if (connection.bookingCalendarId) return connection.bookingCalendarId;
    const owner = {_id: connectionId, connectionVersion: connection.connectionVersion};
    const lease = randomBytes(16).toString('hex');
    const locked = await connections.updateOne(
      {...owner, bookingCalendarId: {$exists: false},
        $or: [{setupUntil: {$exists: false}}, {setupUntil: {$lt: new Date()}}]},
      {$set: {setupUntil: new Date(Date.now()+60000), setupLease: lease}},
    );
    if (!locked.matchedCount) throw new CalendarError('The booking calendar is being prepared. Try again shortly.');
    const marker = 'Care Ledger booking calendar '+digest(config.clientId).slice(0, 24);
    const existing = (await listCalendars(token, true)).find(calendar => calendar.description === marker);
    const calendar = existing ?? await googleRequest(googleApi+'/calendars', {
      method: 'POST',
      headers: {Authorization: 'Bearer '+token,'Content-Type': 'application/json'},
      body: JSON.stringify({summary:'Care Ledger Bookings',description:marker,timeZone:'Australia/Melbourne'}),
    });
    if (!calendar?.id) throw new CalendarError('Google could not create the booking calendar.');
    const saved = await connections.updateOne({...owner, setupLease:lease},
      {$set:{bookingCalendarId:calendar.id},$unset:{setupUntil:'',setupLease:''}});
    if (!saved.matchedCount) throw new CalendarError('The Google connection changed while preparing the booking calendar.');
    return calendar.id;
  }

  return {
    async status() {
      const connection = await connections.findOne({_id: connectionId}, {projection: {token: 0}});
      return {
        enabled: Boolean(config),
        mode: connection?.disconnected ? 'manual' : connection ? 'connected' :
          env.GOOGLE_CALENDAR_REFRESH_TOKEN ? 'legacy' : 'manual',
        selected: connection?.selected ?? [],
        bookingSyncEnabled: Boolean(connection?.canWrite && !connection.disconnected),
      };
    },

    async start(sessionId) {
      if (!config) throw new CalendarError('Google Calendar setup is incomplete.');
      const state = randomBytes(32).toString('base64url');
      const verifier = randomBytes(32).toString('base64url');
      await states.insertOne({
        _id: digest(state), session: digest(sessionId), verifier,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      });
      const params = new URLSearchParams({
        client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code',
        access_type: 'offline', prompt: 'consent', scope: scopes.join(' '), state,
        code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      });
      return 'https://accounts.google.com/o/oauth2/v2/auth?' + params;
    },

    async complete(sessionId, query) {
      if (!config || typeof query.state !== 'string' || query.state.length !== 43) {
        throw new CalendarError('This Google connection request expired. Start again.', 400);
      }
      const state = await states.findOneAndDelete({
        _id: digest(query.state), session: digest(sessionId), expiresAt: {$gt: new Date()},
      });
      if (!state) throw new CalendarError('This Google connection request expired. Start again.', 400);
      if (query.error || typeof query.code !== 'string' || !query.code) {
        throw new CalendarError('Google Calendar permission was declined or incomplete.', 400);
      }
      const result = await tokenRequest(config.clientId, config.clientSecret, {
        grant_type: 'authorization_code', code: query.code, code_verifier: state.verifier,
        redirect_uri: config.redirectUri,
      });
      if (typeof result.refresh_token !== 'string' || !result.refresh_token) {
        throw new CalendarError('Google did not grant offline access. Reconnect and review the consent screen.', 400);
      }
      const calendars = await listCalendars(result.access_token);
      const primary = calendars.find(calendar => calendar.primary);
      if (!primary) throw new CalendarError('Google did not return a primary calendar.');
      const previous = await connections.findOne({_id: connectionId}, {projection: {selected: 1, primaryId: 1, bookingCalendarId: 1}});
      const sameAccount = previous?.primaryId === primary.id;
      const selected = sameAccount ? (previous.selected ?? [])
        .map(saved => calendars.find(calendar => calendar.id === saved.id)).filter(Boolean) : [];
      if (!selected.length) selected.push(primary);
      await readableWindow(result.access_token, selected.map(calendar => calendar.id));
      await connections.replaceOne({_id: connectionId}, {
        _id: connectionId,
        connectionVersion: randomBytes(16).toString('hex'),
        token: encrypt(result.refresh_token, config.key),
        primaryId: primary.id,
        canWrite: typeof result.scope !== 'string' || result.scope.split(/\s+/).includes(writeScope),
        ...(sameAccount && previous.bookingCalendarId ? {bookingCalendarId:previous.bookingCalendarId} : {}),
        selected,
      }, {upsert: true});
      cachedToken = undefined;
    },

    async calendars() {
      const connection = await connections.findOne({_id: connectionId, disconnected: {$ne: true}});
      if (!connection) throw new CalendarError('Connect a Google account first.', 400);
      return listCalendars(await tokenFor(connection));
    },

    async select(ids) {
      if (!Array.isArray(ids) || !ids.length || ids.length > 25 ||
          ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) {
        throw new CalendarError('Select between 1 and 25 Google calendars.', 400);
      }
      const connection = await connections.findOne({_id: connectionId, disconnected: {$ne: true}});
      if (!connection) throw new CalendarError('Connect a Google account first.', 400);
      const token = await tokenFor(connection);
      const calendars = await listCalendars(token);
      const selected = ids.map(id => calendars.find(calendar => calendar.id === id));
      if (selected.some(calendar => !calendar)) throw new CalendarError('Choose calendars from your connected account.', 400);
      await readableWindow(token, ids);
      const updated = await connections.updateOne(
        {_id: connectionId, connectionVersion: connection.connectionVersion}, {$set: {selected}}
      );
      if (!updated.matchedCount) throw new CalendarError('The Google connection changed. Try again.', 409);
    },

    async test() {
      const connection = await connections.findOne({_id: connectionId, disconnected: {$ne: true}});
      if (!connection) throw new CalendarError('Connect a Google account first.', 400);
      await readableWindow(await tokenFor(connection), connection.selected.map(calendar => calendar.id));
    },

    async disconnect(sessionId) {
      await states.deleteMany({session: digest(sessionId)});
      await connections.updateOne({_id: connectionId},
        {$set:{disconnected:true},$unset:{token:'',selected:'',canWrite:'',connectionVersion:'',setupLease:'',setupUntil:''}}, {upsert:true});
      cachedToken = undefined;
    },

    async syncTarget(session) {
      const connection = await connections.findOne({_id:connectionId,disconnected:{$ne:true}}, {session,projection:{primaryId:1}});
      return connection?.primaryId;
    },

    async syncBooking(booking) {
      const connection = await connections.findOne({_id:connectionId,disconnected:{$ne:true}});
      if (!connection || connection.primaryId !== booking.calendarSync.account) {
        throw new CalendarError('Reconnect the original Google account to sync this booking.', 409);
      }
      if (!connection.canWrite) throw new CalendarError('Reconnect Google Calendar and allow booking event access.',409);
      const token = await tokenFor(connection);
      const calendarId = await bookingCalendar(connection,token);
      const events = googleApi+'/calendars/'+encodeURIComponent(calendarId)+'/events';
      const eventId = 'ca'+booking._id;
      const headers = {Authorization:'Bearer '+token};
      const existing = await googleRequest(events+'/'+eventId,{headers},[404,410]);
      if (existing?.id === eventId && existing.status !== 'cancelled') return;
      const busy = await busyPeriods(token,connection.selected.map(calendar=>calendar.id),booking.start,booking.end);
      if (busy.some(period=>period.start<booking.end&&period.end>booking.start)) {
        throw new CalendarError('This confirmed booking conflicts with Google Calendar. Resolve the conflict and retry.',409);
      }
      const currentConnection = await connections.findOne({_id:connectionId,connectionVersion:connection.connectionVersion},
        {projection:{_id:1}});
      if (!currentConnection) throw new CalendarError('The Google connection changed. Retry calendar sync.',409);
      const created = await googleRequest(events, {
        method:'POST',
        headers:{...headers,'Content-Type':'application/json'},
        body:JSON.stringify({
          id:eventId,summary:'Care booking',visibility:'private',
          start:{dateTime:booking.start.toISOString()},end:{dateTime:booking.end.toISOString()},
        }),
      },[404,409]);
      if (created?.httpStatus===404) {
        await connections.updateOne({_id:connectionId,connectionVersion:connection.connectionVersion,bookingCalendarId:calendarId},
          {$unset:{bookingCalendarId:''}});
        throw new CalendarError('Google is preparing a replacement booking calendar.');
      }
      if (created?.httpStatus===409) {
        const current = await googleRequest(events+'/'+eventId,{headers});
        if (current?.id === eventId && current.status !== 'cancelled') return;
      }
      if (created?.id !== eventId) throw new CalendarError('Google could not verify the booking event.');
    },

    async availableSlots(slots) {
      if (!slots.length) return slots;
      const connection = await connections.findOne({_id: connectionId});
      if (connection?.disconnected) return slots;
      const legacyToken = env.GOOGLE_CALENDAR_REFRESH_TOKEN;
      if (!connection && !legacyToken) return slots;
      const ids = connection ? connection.selected.map(calendar => calendar.id) : [env.GOOGLE_CALENDAR_ID || 'primary'];
      const token = connection ? await tokenFor(connection) :
        await accessToken(legacyToken, env.GOOGLE_CALENDAR_CLIENT_ID, env.GOOGLE_CALENDAR_CLIENT_SECRET);
      const end = slots.reduce((latest, slot) => slot.end > latest ? slot.end : latest, slots[0].end);
      const periods = await busyPeriods(token, ids, slots[0].start, end);
      return slots.filter(slot => !periods.some(period => period.start < slot.end && period.end > slot.start));
    },
  };
}

export function registerGoogleCalendarRoutes(app, {google, csrf, wrap}) {
  const base = '/portal-api/manage/google';
  const handle = fn => wrap(async (req, res) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (!(error instanceof CalendarError)) throw error;
      res.status(error.status).json({error: error.message});
    }
  });
  app.get(base, handle(async (req, res) => res.json(await google.status())));
  app.post(base + '/connect', csrf, handle(async (req, res) => res.json({url: await google.start(req.sessionID)})));
  app.get(callbackPath, wrap(async (req, res) => {
    res.set('Referrer-Policy', 'no-referrer');
    try {
      await google.complete(req.sessionID, req.query);
      res.redirect(303, '/portal.html?calendar=connected');
    } catch (error) {
      if (!(error instanceof CalendarError)) console.error('Google Calendar connection failed:', error.name);
      res.redirect(303, '/portal.html?calendar=failed');
    }
  }));
  app.get(base + '/calendars', handle(async (req, res) => res.json({calendars: await google.calendars()})));
  app.post(base + '/calendars', csrf, handle(async (req, res) => {
    await google.select(req.body?.ids);
    res.json({ok: true});
  }));
  app.post(base + '/test', csrf, handle(async (req, res) => {
    await google.test();
    res.json({ok: true});
  }));
  app.post(base + '/disconnect', csrf, handle(async (req, res) => {
    await google.disconnect(req.sessionID);
    res.json({ok: true});
  }));
}

import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {MongoMemoryReplSet} from 'mongodb-memory-server';
import {MongoClient} from 'mongodb';
import bcrypt from 'bcryptjs';
import {chromium} from 'playwright';
import {DateTime} from 'luxon';

const replica=await MongoMemoryReplSet.create({binary:{version:'7.0.14'},replSet:{count:1,args:['--nounixsocket']}});
const client=new MongoClient(replica.getUri());
const base='http://127.0.0.1:4318',admin='owner@example.test',password='test-only-passphrase';
const start=DateTime.now().setZone('Australia/Melbourne').plus({days:5}).startOf('day').plus({hours:10});
const busyStart=start.plus({days:2}),busyEnd=busyStart.plus({hours:2});
const format=t=>t.toFormat("yyyy-MM-dd'T'HH:mm");
let server,browser;
try{
 await client.connect();
 const env={...process.env,MONGODB_URI:replica.getUri(),MONGODB_DB:'portal_test',ADMIN_EMAIL:admin,ADMIN_PASSWORD_HASH:await bcrypt.hash(password,4),SESSION_SECRET:'a-disposable-session-secret-for-tests',PORT:'4318',NODE_ENV:'test'};
 for(const key of Object.keys(env))if(key.startsWith('GOOGLE_CALENDAR_'))delete env[key];
 Object.assign(env,{
  GOOGLE_CALENDAR_CLIENT_ID:'test-client',GOOGLE_CALENDAR_CLIENT_SECRET:'test-secret',
  GOOGLE_CALENDAR_TOKEN_KEY:'ab'.repeat(32),GOOGLE_CALENDAR_REDIRECT_URI:base+'/portal-api/manage/google/callback',
  PORTAL_TEST_BUSY_START:busyStart.toUTC().toISO(),PORTAL_TEST_BUSY_END:busyEnd.toUTC().toISO()
 });
 server=spawn(process.execPath,['--import','./scripts/fixtures/google-calendar.mjs','server.js'],{env,stdio:['ignore','pipe','inherit']});
 await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('Test server exited');})]);
 browser=await chromium.launch();
 const owner=await browser.newContext(),first=await browser.newContext(),second=await browser.newContext();
 async function post(ctx,path,data,csrf='',status=200){
  const response=await ctx.request.post(base+path,{data,headers:{'X-CSRF-Token':csrf}});
  assert.equal(response.status(),status,await response.text());return response.json();
 }
 const get=async(ctx,path)=>(await ctx.request.get(base+path)).json();
 const {csrf}=await post(owner,'/api/login',{email:admin,password});
 const manage=(path,data,status)=>post(owner,'/portal-api/manage/'+path,data,csrf,status);
 const db=client.db('portal_test');
 const fid=(await db.collection('families').insertOne({name:'Existing family',nameKey:'existing family'})).insertedId;
 await db.collection('expenses').insertOne({familyId:fid,purchaseDate:DateTime.now().setZone('Australia/Melbourne').toISODate(),description:'Private purchase',amountCents:4200});
 const {token}=await manage('invite',{id:String(fid)});
 const details={password,phone:'0400000000',emergency:'Alex 0400000001'};
 await post(second,'/portal-api/register',{...details,invite:token,email:'existing@example.test'});
 await post(first,'/portal-api/register',{...details,name:'New family',child:'Jamie',email:'new@example.test'});
 const guest=await browser.newPage({viewport:{width:375,height:812},isMobile:true,hasTouch:true});
 await guest.goto(base);
 await guest.getByRole('heading',{name:'Sign in to your family portal'}).waitFor();
 assert.equal(await guest.locator('#register').isVisible(),false);
 assert.equal(await guest.evaluate(()=>document.documentElement.scrollWidth),375);
 await guest.getByRole('button',{name:'Create an account'}).click();
 await guest.getByRole('heading',{name:'Create your family account'}).waitFor();
 await guest.goto(base+'/portal.html#invite=example-invitation');
 await guest.locator('#register').waitFor();
 assert.equal(await guest.locator('[name=invite]').inputValue(),'example-invitation');
 await guest.goto(base);
 const login=guest.locator('#login');
 await login.getByLabel('Email').fill('new@example.test');
 await login.getByLabel('Password').fill(password);
 await login.getByRole('button',{name:'Sign in'}).click();
 await guest.getByRole('heading',{name:'New family'}).waitFor();
 await guest.getByRole('button',{name:'Sign out'}).click();
 await guest.getByRole('heading',{name:'Sign in to your family portal'}).waitFor();
 await guest.close();
 const page=await first.newPage();await page.goto(base);await page.getByRole('heading',{name:'New family'}).waitFor();
 const own=await get(first,'/portal-api/home?familyId='+fid);
 assert.equal(own.expenses.length,0);assert.equal(own.children[0].name,'Jamie');
 assert.equal((await get(second,'/portal-api/home')).expenses[0].description,'Private purchase');
 const otherSession=await get(second,'/portal-api/home');
 await post(second,'/portal-api/child',{id:own.children[0]._id,notes:'wrong family'},otherSession.csrf,400);
 await post(first,'/portal-api/child',{id:own.children[0]._id,notes:'Afternoon nap'},own.csrf);
 assert.equal((await get(first,'/portal-api/home')).account.childNotes[own.children[0]._id],'Afternoon nap');
 assert.equal((await first.request.get(base+'/api/expenses')).status(),401);
 assert.equal((await first.request.get(base+'/portal-api/manage')).status(),401);
 const slot={start:format(start),end:format(start.plus({hours:2})),standard:'25.50',short:'50',noticeHours:48};
 await manage('slots',slot);await manage('slots',slot,400);
 await page.reload();
 const familyNav=page.locator('#family-week');
 await familyNav.getByRole('button',{name:'Month',exact:true}).click();
 if(start.month!==DateTime.now().setZone('Australia/Melbourne').month)await familyNav.getByRole('button',{name:'Next month'}).click();
 await page.locator('#calendar .date-grid button:enabled').first().click();
 assert.equal(await page.locator('#calendar .calendar-hour').count(),24);
 await page.getByRole('button',{name:'Request booking'}).click();
 await page.getByText(/Your carer will call before requesting payment/).waitFor();
 const booking=(await get(first,'/portal-api/home')).bookings[0];assert.equal(booking.deposit,2550);
 assert.equal((await get(second,'/portal-api/home')).bookings.length,0);
 await post(second,'/portal-api/request',{id:booking._id,deposit:2550},otherSession.csrf,400);
 await post(second,'/portal-api/manage/action',{id:booking._id,action:'paid'},otherSession.csrf,401);
 await manage('action',{id:booking._id,action:'paid'},400);
 await manage('action',{id:booking._id,action:'approve'});
 await page.reload();await page.getByText('Transfer $25.50 using '+booking.reference,{exact:false}).waitFor();
 await manage('action',{id:booking._id,action:'paid'});
 await page.reload();await page.getByRole('link',{name:'Add to Google Calendar'}).waitFor();
 await manage('slots',{...slot,start:format(start.plus({days:1})),end:format(start.plus({days:1,hours:2})),noticeHours:240});
 const other=await get(second,'/portal-api/home');assert.equal(other.open[0].deposit,5000);
 const attempt=ctx=>ctx.request.post(base+'/portal-api/request',{data:{id:other.open[0]._id,deposit:5000},headers:{'X-CSRF-Token':ctx===first?own.csrf:other.csrf}});
 assert.deepEqual((await Promise.all([attempt(first),attempt(second)])).map(r=>r.status()).sort(),[200,400]);
 const overdue=(await db.collection('bookingSlots').insertOne({start:new Date(Date.now()-7200000),end:new Date(Date.now()-3600000),familyId:fid,status:'deposit',reference:'TEST-OVERDUE',deposit:2500})).insertedId;
 assert.ok((await get(owner,'/portal-api/manage')).rows.some(row=>row._id===String(overdue)));
 await manage('action',{id:String(overdue),action:'paid'});
 assert.equal((await db.collection('bookingSlots').findOne({_id:overdue})).status,'confirmed');
 const google='/portal-api/manage/google';
 const carer=await owner.newPage();
 await carer.goto(base+'/portal.html');
 const settings=carer.getByRole('button',{name:'Settings',exact:true});
 assert.equal(await carer.locator('#owner-settings').isVisible(),false);
 await settings.click();
 await carer.locator('#google-panel summary').click();
 await carer.getByRole('button',{name:'Connect Google Calendar',exact:true}).waitFor();
 await post(first,google+'/connect',{},own.csrf,401);
 await post(owner,google+'/connect',{},'',403);
 assert.equal((await first.request.get(base+google)).status(),401);
 const authorization=new URL((await manage('google/connect',{})).url);
 assert.equal(authorization.origin,'https://accounts.google.com');
 assert.equal(authorization.searchParams.get('access_type'),'offline');
 const callback=new URL(base+google+'/callback');
 callback.search=new URLSearchParams({state:authorization.searchParams.get('state'),code:authorization.searchParams.get('code_challenge')});
 assert.equal((await first.request.get(callback.href)).status(),401);
 const outcome=await owner.request.get(callback.href,{maxRedirects:0});
 assert.equal(outcome.headers().location,'/portal.html?calendar=connected');
 assert.equal((await owner.request.get(callback.href,{maxRedirects:0})).headers().location,'/portal.html?calendar=failed');
 const dbConnection=await db.collection('googleCalendarConnections').findOne({_id:'carer'});
 assert.ok(dbConnection.token.ciphertext);
 assert.ok(!JSON.stringify(dbConnection).includes('fake-refresh'));
 await carer.reload();
 await settings.click();
 await carer.locator('#google-panel summary').click();
 await carer.getByRole('button',{name:'Choose calendars'}).click();
 await carer.getByRole('checkbox',{name:'Personal test calendar'}).check();
 await carer.getByRole('button',{name:'Save calendar selection'}).click();
 await carer.getByText('Google connected. Checking busy times on Primary test calendar, Personal test calendar.').waitFor();
 await carer.getByRole('button',{name:'Test connection'}).click();
 await carer.getByText(/Google Calendar verified/).waitFor();
 await manage('slots',{...slot,start:format(busyStart),end:format(busyEnd)});
 const blocked=await db.collection('bookingSlots').findOne({start:busyStart.toJSDate()});
 const filtered=await get(second,'/portal-api/home');
 assert.ok(!filtered.open.some(s=>s._id===String(blocked._id)));
 assert.equal((await get(owner,'/portal-api/manage')).rows.find(row=>row._id===String(blocked._id)).calendarAvailability,'busy');
 assert.ok(!JSON.stringify(filtered).includes('Personal test calendar'));
 assert.ok(!JSON.stringify(filtered).includes(booking.reference));
 await post(second,'/portal-api/request',{id:String(blocked._id),deposit:2550},otherSession.csrf,400);
 const syncId=(await db.collection('bookingSlots').insertOne({
  start:busyStart.toJSDate(),end:busyEnd.toJSDate(),familyId:fid,status:'deposit',reference:'TEST-GOOGLE',deposit:2500,
 })).insertedId;
 await manage('action',{id:String(syncId),action:'paid'});
 async function waitForSync(state,id=syncId){
  for(let i=0;i<60;i++){
   const booking=await db.collection('bookingSlots').findOne({_id:id});
   assert.equal(booking.status,'confirmed');
   if(booking.calendarSync?.state===state)return booking.calendarSync;
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.fail('Calendar sync did not reach '+state);
 }
 await waitForSync('attention');
 assert.equal((await get(second,'/portal-api/home')).bookings.find(s=>s._id===String(syncId)).calendarSync,undefined);
 await manage('google/calendars',{ids:['test-primary']});
 await manage('calendar-retry',{id:String(syncId)});
 await waitForSync('synced');
 await db.collection('bookingSlots').updateOne({_id:syncId},{$set:{'calendarSync.state':'attention'}});
 await manage('calendar-retry',{id:String(syncId)});
 await waitForSync('synced');
 async function reconnect(revoked=false){
  const consent=new URL((await manage('google/connect',{})).url);
  const callback=new URL(base+google+'/callback');
  callback.search=new URLSearchParams({
   state:consent.searchParams.get('state'),
   code:(revoked?'revoked:':'')+consent.searchParams.get('code_challenge'),
  });
  assert.equal((await owner.request.get(callback.href,{maxRedirects:0})).headers().location,'/portal.html?calendar=connected');
 }
 await reconnect(true);
 const reconnectId=(await db.collection('bookingSlots').insertOne({
  start:busyStart.minus({hours:2}).toJSDate(),end:busyStart.toJSDate(),
  familyId:fid,status:'deposit',reference:'TEST-RECONNECT',deposit:2500,
 })).insertedId;
 await manage('action',{id:String(reconnectId),action:'paid'});
 const reconnectSync=await waitForSync('attention',reconnectId);
 assert.equal(reconnectSync.attempts,1);
 assert.match(reconnectSync.error,/Reconnect your Google account/);
 await carer.reload();
 await carer.getByRole('button',{name:/^Requests/}).click();
 await carer.locator('#requests').getByText(/Reconnect your Google account/).waitFor();
 const familyView=await get(second,'/portal-api/home');
 assert.equal(familyView.bookings.find(row=>row._id===String(reconnectId)).calendarSync,undefined);
 await reconnect();
 await manage('calendar-retry',{id:String(reconnectId)});
 await waitForSync('synced',reconnectId);
 await manage('slots',{...slot,start:format(busyStart.plus({days:1})),end:format(busyEnd.plus({days:1}))});
 const stale=await db.collection('bookingSlots').findOne({start:busyStart.plus({days:1}).toJSDate()});
 assert.ok((await get(second,'/portal-api/home')).calendarError);
 await post(second,'/portal-api/request',{id:String(stale._id),deposit:2550},otherSession.csrf,503);
 await manage('google/disconnect',{});
 assert.equal((await get(owner,google)).mode,'manual');
 assert.ok(!(await get(second,'/portal-api/home')).open.some(s=>s._id===String(blocked._id)));
 const schedule={days:[start.weekday],start:'12:00',end:'14:00',duration:60,noticeHours:48,standard:'20',short:'40',offFrom:'',offThrough:''};
 await carer.setViewportSize({width:375,height:812});
 await carer.reload();
 await settings.click();
 await carer.locator('#booking-settings summary').click();
 const weeklyForm=carer.locator('#weekly-availability');
 await weeklyForm.locator('[name=days][value="'+start.weekday+'"]').check();
 for(const name of ['start','end','duration','noticeHours','standard','short']){
  await weeklyForm.locator('[name='+name+']').fill(String(schedule[name]));
 }
 await weeklyForm.getByRole('button',{name:'Save weekly availability'}).click();
 await carer.getByText('Weekly availability saved.',{exact:true}).waitFor();
 assert.equal(await carer.evaluate(()=>document.documentElement.scrollWidth),375);
 const repeating=await db.collection('bookingSlots').find({source:'weekly',status:'available'}).sort({start:1}).toArray();
 assert.equal(repeating.length,12);
 const repeatingSlot=repeating[1];
 const portal=await get(second,'/portal-api/home');
 assert.ok(!portal.open.some(s=>s._id===String(repeating[0]._id)),'post-booking hour is unavailable');
 await post(second,'/portal-api/request',{id:String(repeating[0]._id),deposit:2000},otherSession.csrf,400);
 const offDay=start.plus({weeks:2}).toISODate();
 for(const times of [{from:'12:15',to:'12:30'},{from:'',to:''}]){
  await manage('time-off',{date:offDay,...times});
  const rows=(await get(second,'/portal-api/home')).open;
  assert.ok(!rows.some(row=>row._id===String(repeating[4]._id)));
  assert.equal(rows.some(row=>row._id===String(repeating[5]._id)),Boolean(times.from));
  const block=(await get(owner,'/portal-api/manage')).timeOff[0];
  await manage('remove-time-off',{id:block._id});
 }
 const opening=portal.open.find(s=>s._id===String(repeatingSlot._id));
 await post(second,'/portal-api/request',{id:opening._id,deposit:opening.deposit},otherSession.csrf);
 const off=start.plus({weeks:1}).toISODate();
 await manage('weekly',{...schedule,offFrom:off,offThrough:off});
 assert.equal(await db.collection('bookingSlots').countDocuments({source:'weekly',status:'available'}),9);
 assert.equal((await db.collection('bookingSlots').findOne({_id:repeatingSlot._id})).status,'deposit');
 await manage('weekly',{days:[]});
 assert.equal(await db.collection('bookingSlots').countDocuments({source:'weekly',status:'available'}),0);
 assert.ok(await db.collection('bookingSlots').findOne({_id:repeatingSlot._id}));
 await carer.reload();
 await carer.getByRole('heading',{name:'Availability calendar'}).waitFor();
 await carer.locator('#carer-week').getByRole('button',{name:'Next week'}).click();
 await carer.locator('#carer-week').getByRole('button',{name:'Month',exact:true}).click();
 assert.equal(await carer.evaluate(()=>document.documentElement.scrollWidth),375);
 await carer.locator('#carer-calendar .date-grid button').first().click();
 await carer.getByRole('button',{name:'Block time on this date'}).click();
 assert.ok(await carer.locator('#block-time [name=date]').inputValue());
 console.log('Weekly availability passed: recurring sessions, time off, navigation and existing booking preservation.');
 console.log('Google Calendar integration passed with a simulated provider: session-bound consent, encrypted storage, selection, privacy, busy-time checks, provider outage and disconnect.');
 console.log('Portal integration passed: invitations, onboarding, weekly expense privacy, owner isolation, callback, deposit tiers, transfer confirmation and concurrent requests.');
}finally{
 await browser?.close();if(server&&server.exitCode===null){const stopped=once(server,'exit');server.kill();await stopped;}
 await client.close();await replica.stop();
}

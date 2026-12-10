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
let server,browser;
try{
 await client.connect();
 const env={...process.env,MONGODB_URI:replica.getUri(),MONGODB_DB:'portal_test',ADMIN_EMAIL:admin,ADMIN_PASSWORD_HASH:await bcrypt.hash(password,4),SESSION_SECRET:'a-disposable-session-secret-for-tests',PORT:'4318',NODE_ENV:'test'};
 for(const key of Object.keys(env))if(key.startsWith('GOOGLE_CALENDAR_'))delete env[key];
 server=spawn(process.execPath,['server.js'],{env,stdio:['ignore','pipe','inherit']});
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
 const page=await first.newPage();await page.goto(base+'/portal.html');await page.getByRole('heading',{name:'New family'}).waitFor();
 const own=await get(first,'/portal-api/home?familyId='+fid);
 assert.equal(own.expenses.length,0);assert.equal(own.children[0].name,'Jamie');
 assert.equal((await get(second,'/portal-api/home')).expenses[0].description,'Private purchase');
 const otherSession=await get(second,'/portal-api/home');
 await post(second,'/portal-api/child',{id:own.children[0]._id,notes:'wrong family'},otherSession.csrf,400);
 await post(first,'/portal-api/child',{id:own.children[0]._id,notes:'Afternoon nap'},own.csrf);
 assert.equal((await get(first,'/portal-api/home')).account.childNotes[own.children[0]._id],'Afternoon nap');
 assert.equal((await first.request.get(base+'/api/expenses')).status(),401);
 assert.equal((await first.request.get(base+'/portal-api/manage')).status(),401);
 const start=DateTime.now().setZone('Australia/Melbourne').plus({days:5}).startOf('day').plus({hours:10});
 const format=t=>t.toFormat("yyyy-MM-dd'T'HH:mm");
 const slot={start:format(start),end:format(start.plus({hours:2})),standard:'25.50',short:'50',noticeHours:48};
 await manage('slots',slot);await manage('slots',slot,400);
 await page.reload();await page.getByRole('button',{name:'Request booking'}).click();
 await page.getByText(/Your carer will call before requesting payment/).waitFor();
 const booking=(await get(first,'/portal-api/home')).bookings[0];assert.equal(booking.deposit,2550);
 assert.equal((await get(second,'/portal-api/home')).bookings.length,0);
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
 console.log('Portal integration passed: invitations, onboarding, weekly expense privacy, owner isolation, callback, deposit tiers, transfer confirmation and concurrent requests.');
}finally{
 await browser?.close();if(server&&server.exitCode===null){const stopped=once(server,'exit');server.kill();await stopped;}
 await client.close();await replica.stop();
}

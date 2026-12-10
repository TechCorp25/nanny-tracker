import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import {ObjectId} from 'mongodb';
import {randomBytes,createHash} from 'node:crypto';
import {DateTime} from 'luxon';

const zone='Australia/Melbourne';
const invalid=message=>{throw Object.assign(new Error(message),{status:400});};
function field(value,label,max=150){
 if(typeof value!=='string'||!value.trim()||value.trim().length>max)invalid('Enter a valid '+label+'.');
 return value.trim();
}
function amount(value){
 if(!/^\d{1,6}(\.\d{1,2})?$/.test(String(value))||Number(value)<=0)invalid('Enter a positive deposit in dollars.');
 return Math.round(Number(value)*100);
}
function instant(value){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value))invalid('Choose a Melbourne date and time.');
 const time=DateTime.fromISO(value,{zone});
 if(time.toFormat("yyyy-MM-dd'T'HH:mm")!==value||time.getPossibleOffsets().length!==1)invalid('Choose an unambiguous local time.');
 return time.toJSDate();
}
const hash=value=>createHash('sha256').update(value).digest('hex');
const deposit=(slot,now)=>slot.start-now<slot.noticeHours*3600000?slot.shortCents:slot.standardCents;
// Ask only for busy intervals. Event titles and attendees never enter portal responses.
async function availableSlots(slots){
 const {GOOGLE_CALENDAR_REFRESH_TOKEN:refresh,GOOGLE_CALENDAR_CLIENT_ID:id,GOOGLE_CALENDAR_CLIENT_SECRET:secret}=process.env;
 if(!slots.length||!(refresh||id||secret))return slots;
 if(!refresh||!id||!secret)invalid('Calendar connection needs attention. Contact your carer.');
 const token=await fetch('https://oauth2.googleapis.com/token',{method:'POST',signal:AbortSignal.timeout(8000),
  body:new URLSearchParams({client_id:id,client_secret:secret,refresh_token:refresh,grant_type:'refresh_token'})});
 if(!token.ok)invalid('Google Calendar is unavailable. Try again later.');
 const {access_token}=await token.json(),calendar=process.env.GOOGLE_CALENDAR_ID||'primary';
 const response=await fetch('https://www.googleapis.com/calendar/v3/freeBusy',{method:'POST',signal:AbortSignal.timeout(8000),
  headers:{Authorization:'Bearer '+access_token,'Content-Type':'application/json'},
  body:JSON.stringify({timeMin:slots[0].start.toISOString(),timeMax:slots.at(-1).end.toISOString(),items:[{id:calendar}]})});
 if(!response.ok)invalid('Google Calendar is unavailable. Try again later.');
 const result=(await response.json()).calendars?.[calendar];
 if(!Array.isArray(result?.busy)||result.errors?.length)invalid('Google Calendar availability could not be verified.');
 return slots.filter(slot=>!result.busy.some(period=>new Date(period.start)<slot.end&&new Date(period.end)>slot.start));
}
export async function registerPortal(app,{db,client,auth,csrf,wrap}){
 const accounts=db.collection('clientAccounts'),slots=db.collection('bookingSlots'),invites=db.collection('clientInvites'),families=db.collection('families');
 await accounts.createIndex({familyId:1},{unique:true});
 await slots.createIndex({reference:1},{unique:true,sparse:true});
 await invites.createIndex({expires:1},{expireAfterSeconds:0});
 const config=db.collection('bookingConfig');
 await config.updateOne({_id:'calendar'},{$setOnInsert:{revision:0}},{upsert:true});
 const clientOnly=(req,res,next)=>req.session.user==='client'?next():res.status(401).json({error:'Family sign-in required.'});
 const endpoint=fn=>wrap(async(req,res)=>{try{await fn(req,res);}catch(e){
  if(e.status===400)return res.status(400).json({error:e.message});
  if(e.code===11000)return res.status(409).json({error:'Details already in use. Ask your carer for access.'});
  throw e;
 }});
 const limit=rateLimit({windowMs:900000,limit:20});
 const familyId=req=>new ObjectId(req.session.familyId);
 const familyData=(body)=>({phone:field(body.phone,'callback number',60),emergency:field(body.emergency,'emergency contact and phone number',200)});
 async function signIn(req,res,id){
  await new Promise((ok,no)=>req.session.regenerate(e=>e?no(e):ok()));
  Object.assign(req.session,{user:'client',familyId:String(id),csrf:randomBytes(24).toString('hex')});
  res.json({ok:true});
 }
 app.use('/portal-api',(req,res,next)=>{res.set('Cache-Control','no-store');next();});
 app.post('/portal-api/register',limit,endpoint(async(req,res)=>{
  const b=req.body,email=field(b.email,'email').toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||typeof b.password!=='string'||b.password.length<12||Buffer.byteLength(b.password)>72)invalid('Enter an email and a password of at least 12 characters and at most 72 bytes.');
  const profile=familyData(b),passwordHash=await bcrypt.hash(b.password,12);
  let fid;
  await client.withSession(session=>session.withTransaction(async()=>{
   if(b.invite){
    const invite=await invites.findOneAndDelete({_id:hash(field(b.invite,'invitation')),expires:{$gt:new Date()}},{session});
    if(!invite)invalid('Invitation expired or invalid.');
    fid=invite.familyId;
   }else{
    const name=field(b.name,'family name',100),child=field(b.child,'child name',100);
    fid=(await families.insertOne({name,nameKey:name.toLowerCase(),createdAt:new Date()},{session})).insertedId;
    await db.collection('children').insertOne({familyId:fid,name:child,nameKey:child.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase(),createdAt:new Date()},{session});
   }
   await accounts.insertOne({_id:email,familyId:fid,passwordHash,...profile,approved:Boolean(b.invite)},{session});
  }));
  await signIn(req,res,fid);
 }));
 app.post('/portal-api/login',limit,endpoint(async(req,res)=>{
  const account=await accounts.findOne({_id:field(req.body.email,'email').toLowerCase()});
  if(!account||typeof req.body.password!=='string'||!await bcrypt.compare(req.body.password,account.passwordHash))return res.status(401).json({error:'Incorrect credentials.'});
  await signIn(req,res,account.familyId);
 }));
 app.post('/portal-api/logout',clientOnly,csrf,wrap(async(req,res)=>{await new Promise((ok,no)=>req.session.destroy(e=>e?no(e):ok()));res.clearCookie('nanny.sid').json({ok:true});}));
 app.get('/portal-api/home',clientOnly,endpoint(async(req,res)=>{
  const fid=familyId(req),now=new Date();
  const week=DateTime.fromISO(req.query.week||DateTime.now().setZone(zone).toISODate(),{zone}).startOf('week');
  if(!week.isValid)invalid('Choose a valid week.');
  const [family,account,children,expenses,bookings,open]=await Promise.all([
   families.findOne({_id:fid},{projection:{name:1}}),accounts.findOne({familyId:fid},{projection:{passwordHash:0}}),
   db.collection('children').find({familyId:fid,removed:{$ne:true}},{projection:{name:1,archived:1}}).toArray(),
   db.collection('expenses').find({familyId:fid,purchaseDate:{$gte:week.toISODate(),$lt:week.plus({weeks:1}).toISODate()}},{projection:{purchaseDate:1,description:1,amountCents:1,expenseType:1}}).sort({purchaseDate:1}).toArray(),
   slots.find({familyId:fid,end:{$gt:now}}).sort({start:1}).toArray(),slots.find({status:'available',start:{$gt:now}}).sort({start:1}).toArray()]);
  let available=[],calendarError;
  try{available=await availableSlots(open);}catch{calendarError="Availability could not be verified. Please check back shortly.";}
  res.json({calendarError,csrf:req.session.csrf,family,account,children,expenses,week:week.toISODate(),bookings,open:available.map(s=>({_id:s._id,start:s.start,end:s.end,deposit:deposit(s,now)}))});
 }));
 app.post('/portal-api/child',clientOnly,csrf,endpoint(async(req,res)=>{
  const fid=familyId(req),cid=slotId(req.body.id);
  if(!await db.collection('children').findOne({_id:cid,familyId:fid,removed:{$ne:true}}))invalid('Choose a child in your family.');
  if(typeof req.body.notes!=='string'||req.body.notes.length>1200)invalid('Use up to 1200 characters for care notes.');
  await accounts.updateOne({familyId:fid},{$set:{['childNotes.'+cid]:req.body.notes.trim()}});res.json({ok:true});
 }));
 app.post('/portal-api/profile',clientOnly,csrf,endpoint(async(req,res)=>{await accounts.updateOne({familyId:familyId(req)},{$set:familyData(req.body)});res.json({ok:true});}));
 app.post('/portal-api/request',clientOnly,csrf,endpoint(async(req,res)=>{
  const fid=familyId(req);
  await client.withSession(session=>session.withTransaction(async()=>{
   const now=new Date(),account=await accounts.findOneAndUpdate({familyId:fid},{$inc:{requestCount:1}},{session,returnDocument:'after'});
   if(!account.approved&&await slots.findOne({familyId:fid,status:'callback',end:{$gt:now}},{session}))invalid('Your first booking is awaiting a callback.');
   const slot=await slots.findOne({_id:slotId(req.body.id),status:'available',start:{$gt:now}},{session});
   if(!slot||!(await availableSlots([slot])).length)invalid('This time is no longer available.');
   const cents=deposit(slot,now);
   if(req.body.deposit!==cents)invalid('The deposit changed. Refresh the calendar before booking.');
   await slots.updateOne({_id:slot._id},{$set:{status:account.approved?'deposit':'callback',familyId:fid,reference:'NT'+randomBytes(6).toString('hex').toUpperCase(),deposit:cents}},{session});
  }));
  res.json({ok:true});
 }));
 function slotId(value){if(typeof value!=='string'||!ObjectId.isValid(value))invalid('Invalid selection.');return new ObjectId(value);}
 app.use('/portal-api/manage',auth);
 app.get('/portal-api/manage',endpoint(async(req,res)=>{
  const rows=await slots.find({$or:[{end:{$gt:new Date()}},{status:'deposit'}]}).sort({start:1}).toArray();
  const children=await db.collection('children').find({removed:{$ne:true}},{projection:{familyId:1,name:1}}).toArray();
  res.json({csrf:req.session.csrf,rows,children,families:await families.find({},{projection:{name:1}}).sort({name:1}).toArray(),accounts:await accounts.find({},{projection:{familyId:1,phone:1,emergency:1,agreement:1,childNotes:1}}).toArray()});
 }));
 app.post('/portal-api/manage/invite',csrf,endpoint(async(req,res)=>{
  const fid=slotId(req.body.id);
  if(!await families.findOne({_id:fid})||await accounts.findOne({familyId:fid}))invalid('Choose a family without an account.');
  const token=randomBytes(24).toString('hex');
  await invites.insertOne({_id:hash(token),familyId:fid,expires:new Date(Date.now()+86400000)});
  res.json({token});
 }));
 app.post('/portal-api/manage/agreement',csrf,endpoint(async(req,res)=>{
  const agreement=field(req.body.agreement,'agreement',3000);
  const result=await accounts.updateOne({familyId:slotId(req.body.id)},{$set:{agreement}});
  if(!result.matchedCount)invalid('Choose a family with a portal account.');res.json({ok:true});
 }));
 app.post('/portal-api/manage/slots',csrf,endpoint(async(req,res)=>{
  const b=req.body,start=instant(b.start),end=instant(b.end),noticeHours=Number(b.noticeHours);
  if(start<=new Date()||end<=start||!Number.isInteger(noticeHours)||noticeHours<1||noticeHours>8760)invalid('Check the future time range and notice hours.');
  const doc={start,end,noticeHours,standardCents:amount(b.standard),shortCents:amount(b.short),status:'available'};
  await client.withSession(session=>session.withTransaction(async()=>{
   await config.updateOne({_id:'calendar'},{$inc:{revision:1}},{session});
   if(await slots.findOne({start:{$lt:end},end:{$gt:start}},{session}))invalid('This period overlaps another calendar slot.');
   await slots.insertOne(doc,{session});
  }));res.json({ok:true});
 }));
 app.post('/portal-api/manage/action',csrf,endpoint(async(req,res)=>{
  const _id=slotId(req.body.id),action=req.body.action;
  await client.withSession(session=>session.withTransaction(async()=>{
   const row=await slots.findOne({_id},{session});
   if(!row||(row.start<=new Date()&&action!=='paid'))invalid('Refresh the calendar.');
   if(action==='withdraw'&&row.status==='available')await slots.deleteOne({_id},{session});
   else if(action==='approve'&&row.status==='callback'){
    await accounts.updateOne({familyId:row.familyId},{$set:{approved:true}},{session});
    await slots.updateOne({_id},{$set:{status:'deposit'}},{session});
   }else if(action==='paid'&&row.status==='deposit')await slots.updateOne({_id},{$set:{status:'confirmed'}},{session});
   else if(action==='release'&&['callback','deposit'].includes(row.status))await slots.updateOne({_id},{$set:{status:'available'},$unset:{familyId:'',reference:'',deposit:''}},{session});
   else invalid('This action is no longer available.');
  }));res.json({ok:true});
 }));
}

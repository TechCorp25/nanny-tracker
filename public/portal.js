'use strict';
const el=id=>document.getElementById(id),money=cents=>new Intl.NumberFormat('en-AU',{style:'currency',currency:'AUD'}).format(cents/100);
const stamp=value=>new Intl.DateTimeFormat('en-AU',{dateStyle:'medium',timeStyle:'short',timeZone:'Australia/Melbourne'}).format(new Date(value));
const period=row=>stamp(row.start)+' – '+stamp(row.end);
const states={available:'Available',callback:'Awaiting callback interview',deposit:'Awaiting deposit',confirmed:'Confirmed'};
let csrf='';
async function api(path,data){
 const response=await fetch('/portal-api/'+path,data?{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify(data)}:{});
 const result=await response.json();if(!response.ok)throw Error(result.error||'Request failed.');return result;
}
function show(id){
 for(const section of ['guest','client','owner'])el(section).hidden=section!==id;
 const notice=el('notice');
 if(id==='guest')el('login-view').before(notice);
 else el('title').after(notice);
 el('title').hidden=id==='guest';
 el('carer-dashboard').hidden=id!=='owner';
}
function showRegistration(register,focus=false){
 el('login-view').hidden=register;
 el('register-view').hidden=!register;
 el('notice').textContent='';
 if(focus)el(register?'register-heading':'login-heading').focus();
}
el('show-register').onclick=()=>showRegistration(true,true);
el('show-login').onclick=()=>showRegistration(false,true);
function node(tag,parent,text){const item=document.createElement(tag);item.textContent=text||'';parent.append(item);return item;}
function action(parent,label,fn){const button=node('button',parent,label);button.type='button';button.className='secondary small';button.onclick=async()=>{button.disabled=true;try{await fn();}catch(e){el('notice').textContent=e.message;}finally{button.disabled=false;}};}
function list(id,rows,render,empty){const box=el(id);box.replaceChildren();if(!rows.length)node('p',box,empty);for(const row of rows)render(node('article',box),row);}
const melbourneDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Australia/Melbourne'});
const weekDay=new Intl.DateTimeFormat('en-AU',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'});
const dateKey=day=>day.toISOString().slice(0,10);
function moveDay(day,offset){
 const next=new Date(day);next.setUTCDate(next.getUTCDate()+offset);return next;
}
function monday(){
 const day=new Date(melbourneDate.format(new Date())+'T00:00:00Z');
 return moveDay(day,-(day.getUTCDay()+6)%7);
}
const hourFormat=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Australia/Melbourne'});
const monthFormat=new Intl.DateTimeFormat('en-AU',{month:'long',year:'numeric',timeZone:'UTC'});
function localMidnight(day){
 // Melbourne midnight is always on the previous UTC date. Resolve the offset on this specific night.
 const previousNoon=day.getTime()-12*3600000;
 const [h,m]=hourFormat.format(new Date(previousNoon)).split(':').map(Number);
 return previousNoon+((24-h)*60-m)*60000;
}
function bookingCalendar(navId,listId,rows,render,empty){
 const nav=el(navId),body=el(listId),ownerView=navId==='carer-week';
 const today=melbourneDate.format(new Date());
 const anchor=new Date((nav.dataset.anchor||today)+'T00:00:00Z');
 const mode=nav.dataset.mode||'week';
 const monthStart=new Date(Date.UTC(anchor.getUTCFullYear(),anchor.getUTCMonth(),1));
 const first=mode==='month'?monthStart:moveDay(anchor,-((anchor.getUTCDay()+6)%7));
 const nextMonth=new Date(Date.UTC(anchor.getUTCFullYear(),anchor.getUTCMonth()+1,1));
 const count=mode==='month'?moveDay(nextMonth,-1).getUTCDate():7;
 function go(view,date,focus){
  nav.dataset.mode=view;nav.dataset.anchor=dateKey(date);
  bookingCalendar(navId,listId,rows,render,empty);
  if(focus)nav.querySelector('h3').focus();
 }
 nav.replaceChildren();body.replaceChildren();
 const controls=node('div',nav);controls.className='calendar-controls';
 for(const [view,label] of [['week','Week'],['month','Month']]){
  action(controls,label,()=>go(view,anchor,true));
  controls.lastChild.setAttribute('aria-pressed',String(mode===view));
 }
 action(controls,'Today',()=>go(mode,new Date(today+'T00:00:00Z'),true));
 const title=mode==='day'?weekDay.format(anchor):mode==='week'?weekDay.format(first)+' – '+weekDay.format(moveDay(first,6)):monthFormat.format(first);
 const bar=node('div',nav);bar.className='calendar-period';
 for(const dir of [-1,1]){
  if(dir===1){const h=node('h3',bar,title);h.tabIndex=-1;}
  const newDate=mode==='month'?new Date(Date.UTC(anchor.getUTCFullYear(),anchor.getUTCMonth()+dir,1)):moveDay(anchor,dir*(mode==='day'?1:7));
  action(bar,dir<0?'‹':'›',()=>go(mode,newDate,true));
  bar.lastChild.setAttribute('aria-label',(dir<0?'Previous ':'Next ')+mode);
 }
 function matches(start,end){return rows.filter(r=>Date.parse(r.start)<end&&Date.parse(r.end)>start);}
 if(mode==='day'){
  if(ownerView){
   action(body,'Block time on this date',()=>{
    const form=el('block-time');form.closest('details').open=true;
    form.elements.date.value=dateKey(anchor);form.elements.from.focus();
   });
  }
  const start=localMidnight(anchor),end=localMidnight(moveDay(anchor,1));
  const sessions=matches(start,end);
  if(!sessions.length)node('p',body,empty);
  for(let t=start;t<end;t+=3600000){
   const line=node('div',body);line.className='calendar-hour';
   const label=node('time',line,hourFormat.format(new Date(t)));label.dateTime=new Date(t).toISOString();
   const content=node('div',line);
   for(const row of sessions.filter(r=>Date.parse(r.start)<t+3600000&&Date.parse(r.end)>t)){
    if(t===start||Date.parse(row.start)>=t)render(node('article',content),row);
    else node('small',content,ownerView?(states[row.status]||'Time off'):'Available until '+hourFormat.format(new Date(row.end)));
   }
  }
  return;
 }
 const grid=node('div',body);grid.className='date-grid';
 for(const label of ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'])node('small',grid,label);
 if(mode==='month')for(let i=0;i<(first.getUTCDay()+6)%7;i++)node('span',grid);
 let hasSessions=false;
 for(let i=0;i<count;i++){
  const day=moveDay(first,i),key=dateKey(day),sessions=matches(localMidnight(day),localMidnight(moveDay(day,1)));
  const btn=node('button',grid);btn.type='button';
  btn.disabled=!ownerView&&!sessions.length;
  if(key===today)btn.setAttribute('aria-current','date');
  const booked=sessions.some(r=>r.familyId);
  btn.setAttribute('aria-label',weekDay.format(day)+(booked?', booked':sessions.length?', available':''));
  node('strong',btn,String(day.getUTCDate()));
  if(sessions.length){hasSessions=true;node('small',btn,booked?'Booked':sessions.every(r=>r.status==='blocked')?'Off':String(sessions.length));}
  btn.onclick=()=>go('day',day,true);
 }
 if(!hasSessions)node('p',body,empty);
}
async function client(){
 const data=await api('home'+(el('week').value?'?week='+el('week').value:''));csrf=data.csrf;show('client');
 el('title').textContent=data.family.name;el('week').value=data.week;
 for(const key of ['phone','emergency'])el('profile').elements[key].value=data.account[key];
 list('children',data.children,(box,c)=>{
  node('h3',box,c.name+(c.archived?' (archived)':''));
  const label=node('label',box,'Care notes for '+c.name),notes=node('textarea',label);notes.maxLength=1200;
  notes.value=data.account.childNotes?.[c._id]||'';
  action(box,'Save care notes',async()=>{await api('child',{id:c._id,notes:notes.value});el('notice').textContent='Care notes saved.';});
 },'No child profiles on file.');
 el('agreement').textContent=data.account.agreement||'No current agreement on file.';
 bookingCalendar('family-week','calendar',data.open,(box,s)=>{
  node('h4',box,period(s));node('p',box,'Deposit '+money(s.deposit));
  action(box,'Request booking',async()=>{
   await api('request',{id:s._id,deposit:s.deposit});await client();
   el('notice').textContent='Booking requested. Your reference is listed under Your bookings.';
  });
 },data.calendarError||'No available sessions in this period.');
 list('bookings',data.bookings,(box,s)=>{node('h3',box,period(s));node('p',box,states[s.status]+' · '+s.reference);
 node('p',box,s.status==='callback'?'Your carer will call before requesting payment.':s.status==='deposit'?'Transfer '+money(s.deposit)+' using '+s.reference+' as the payment reference. Contact your carer for bank details.':'Deposit received.');
 if(s.status==='confirmed'){const url=new URL('https://calendar.google.com/calendar/render');const compact=v=>new Date(v).toISOString().replace(/[-:]/g,'').replace('.000','');url.search=new URLSearchParams({action:'TEMPLATE',text:'Care booking '+s.reference,dates:compact(s.start)+'/'+compact(s.end)});const a=node('a',box,'Add to Google Calendar');a.href=url.href;a.target='_blank';a.rel='noreferrer';}
 },'No current bookings.');
 el('expenses').replaceChildren();for(const e of data.expenses){const row=node('tr',el('expenses'));for(const value of [e.purchaseDate,e.description,money(e.amountCents)])node('td',row,value);}
 el('total').textContent=data.expenses.length?'Weekly total '+money(data.expenses.reduce((sum,e)=>sum+e.amountCents,0)):'No expenses this week.';
}
async function calendarSettings(){
 const settings=await api('manage/google');
 const status=el('google-status'),actions=el('google-actions'),selection=el('google-selection');
 actions.replaceChildren();
 selection.hidden=true;
 if(settings.mode==='connected'){
  status.textContent='Google connected. Checking busy times on '+settings.selected.map(c=>c.label).join(', ')+'.';
  if(!settings.bookingSyncEnabled)node('p',actions,'Reconnect Google Calendar to sync confirmed bookings.');
  action(actions,'Choose calendars',async()=>{
   const {calendars}=await api('manage/google/calendars');
   const list=el('google-calendars');list.replaceChildren();
   for(const calendar of calendars){
    const label=node('label',list),input=document.createElement('input');
    input.type='checkbox';input.name='calendar';input.value=calendar.id;
    input.checked=settings.selected.some(selected=>selected.id===calendar.id);
    label.append(input,document.createTextNode(calendar.label));
   }
   selection.hidden=false;
  });
  action(actions,'Test connection',async()=>{
   await api('manage/google/test',{});
   status.textContent='Google Calendar verified. Checking '+settings.selected.map(c=>c.label).join(', ')+'.';
  });
 }
 if(settings.mode==='legacy')status.textContent='Using a Google calendar configured on the server.';
 if(settings.mode==='manual')status.textContent='Manual availability. Connect Google to block times when you’re busy.';
 if(settings.enabled)action(actions,settings.mode==='connected'?'Reconnect Google Calendar':'Connect Google Calendar',async()=>{
  const result=await api('manage/google/connect',{});
  location.assign(result.url);
 });
 else node('p',actions,'Google account connection requires server setup.');
 if(settings.mode!=='manual')action(actions,'Disconnect Google Calendar',async()=>{
  if(!window.confirm('Disconnect Google Calendar? Published sessions will use manual availability.'))return;
  await api('manage/google/disconnect',{});
  await calendarSettings();
 });
}
el('google-selection').onsubmit=async event=>{
 event.preventDefault();
 event.submitter.disabled=true;
 try{
  const ids=new FormData(event.currentTarget).getAll('calendar');
  await api('manage/google/calendars',{ids});
  await calendarSettings();
 }catch(error){el('notice').textContent=error.message;}
 finally{event.submitter.disabled=false;}
};
function bookingSection(id){
 for(const button of document.querySelectorAll('.owner-nav button')){
  const target=button.getAttribute('aria-controls');
  el(target).hidden=target!==id;
  button.setAttribute('aria-pressed',String(target===id));
 }
}
for(const button of document.querySelectorAll('.owner-nav button')){
 button.onclick=()=>bookingSection(button.getAttribute('aria-controls'));
}
async function owner(){
 const data=await api('manage');csrf=data.csrf;show('owner');el('title').textContent='Booking management';
 const names=new Map(data.families.map(f=>[f._id,f.name])),accounts=new Map(data.accounts.map(a=>[a.familyId,a]));
 for(const form of ['invite','terms']){const select=el(form).elements.id;select.replaceChildren();for(const f of data.families.filter(f=>accounts.has(f._id)===(form==='terms')))select.add(new Option(f.name,f._id));}
 const terms=el('terms');const loadAgreement=()=>{const id=terms.elements.id.value,account=accounts.get(id);
  terms.elements.agreement.value=account?.agreement||'';
  const details=el('family-details');details.replaceChildren();
  if(account){node('p',details,'Emergency contact: '+account.emergency);for(const child of data.children.filter(c=>c.familyId===id))node('p',details,child.name+' · '+(account.childNotes?.[child._id]||'No care notes.'));}
 };terms.elements.id.onchange=loadAgreement;loadAgreement();
 list('blocks',data.timeOff,(box,b)=>{node('p',box,period(b));action(box,'Remove block',async()=>{await api('manage/remove-time-off',{id:b._id});await owner();});},'');
 const weekly=el('weekly-availability');

 weekly.reset();
 if(data.weekly){
  const values={...data.weekly,standard:(data.weekly.standardCents/100).toFixed(2),short:(data.weekly.shortCents/100).toFixed(2)};
  for(const name of ['start','end','duration','noticeHours','standard','short','offFrom','offThrough']){
   weekly.elements[name].value=values[name]??'';
  }
  for(const day of weekly.querySelectorAll('[name=days]'))day.checked=data.weekly.days.includes(Number(day.value));
 }
 el('clear-weekly').hidden=!data.weekly;
 const render=(box,s)=>{
  node('h4',box,period(s));
  const availability={reserved:'Unavailable',busy:'Blocked by Google Calendar',unknown:'Calendar availability could not be verified'};
  node('p',box,[availability[s.calendarAvailability]||states[s.status],names.get(s.familyId),accounts.get(s.familyId)?.phone,s.reference,s.deposit&&money(s.deposit)].filter(Boolean).join(' · '));
  const actions={available:s.source==='weekly'?[]:[['withdraw','Withdraw session']],callback:[['approve','Interview complete · approve deposit'],['release','Decline and reopen']],deposit:[['paid','Confirm transfer received'],['release','Cancel and reopen']],confirmed:[]};
  for(const [key,label] of actions[s.status].filter(([key])=>key==='paid'||new Date(s.start)>new Date())){
   action(box,label,async()=>{await api('manage/action',{id:s._id,action:key});await owner();});
  }
  if(s.calendarSync){
   const state=s.calendarSync.state;
   node('p',box,state==='synced'?'Added to Google Calendar':s.calendarSync.error||'Google Calendar sync pending');
   if(state==='attention')action(box,'Retry Google Calendar sync',async()=>{
    await api('manage/calendar-retry',{id:s._id});await owner();
   });
  }
 };
 const calendarRows=data.rows.filter(s=>s.status!=='available'||!s.calendarAvailability)
  .concat(data.timeOff.map(b=>({...b,status:'blocked'}))).sort((a,b)=>new Date(a.start)-new Date(b.start));
 bookingCalendar('carer-week','carer-calendar',calendarRows,(box,s)=>{
  if(s.status==='blocked'){node('h4',box,period(s));node('p',box,'Time off');return;}
  if(s.status==='available'||s.status==='confirmed'){render(box,s);return;}
  node('h4',box,period(s));
  node('p',box,states[s.status]+' · '+names.get(s.familyId));
 },'No sessions in this period.');
 const requests=data.rows.filter(row=>['callback','deposit'].includes(row.status)||['pending','attention'].includes(row.calendarSync?.state));
 el('request-count').textContent=requests.length?' ('+requests.length+')':'';
 list('requests',requests,render,'No bookings need attention.');

}
function form(id,path,done){el(id).onsubmit=async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;el('notice').textContent='';try{const result=await api(path,Object.fromEntries(new FormData(el(id))));await done(result);}catch(e){el('notice').textContent=e.message;}finally{button.disabled=false;}};}
for(const id of ['login','register'])form(id,id,async()=>{el(id).reset();await client();});
form('profile','profile',async()=>{await client();el('notice').textContent='Contacts saved.';});
form('block-time','manage/time-off',async()=>{await owner();el('notice').textContent='Time blocked.';});
form('terms','manage/agreement',async()=>{await owner();el('notice').textContent='Agreement saved.';});
form('invite','manage/invite',r=>{el('token').textContent='Share privately with this family. Invitation valid for 24 hours: '+location.origin+'/portal.html#invite='+r.token;});
el('week').onchange=()=>client().catch(e=>el('notice').textContent=e.message);
el('weekly-availability').onsubmit=async event=>{
 event.preventDefault();
 const button=event.submitter,data=new FormData(event.currentTarget);
 button.disabled=true;
 try{
  const days=data.getAll('days').map(Number);
  if(!days.length)throw Error('Choose at least one working day.');
  await api('manage/weekly',{
   ...Object.fromEntries(data),days,duration:Number(data.get('duration')),noticeHours:Number(data.get('noticeHours')),
  });
  await owner();el('notice').textContent='Weekly availability saved.';
 }catch(error){el('notice').textContent=error.message;}
 finally{button.disabled=false;}
};
el('clear-weekly').onclick=async()=>{
 if(!window.confirm('Stop offering new recurring sessions? Existing bookings will stay.'))return;
 try{
  await api('manage/weekly',{days:[]});await owner();el('notice').textContent='Recurring sessions stopped.';
 }catch(error){el('notice').textContent=error.message;}
};
el('signout').onclick=async()=>{try{await api('logout',{});location.replace('/');}catch(e){el('notice').textContent=e.message;}};
async function init(){
 const registration=el('register'),invite=registration.elements.invite;
 invite.value=new URLSearchParams(location.hash.slice(1)).get('invite')||'';
 if(invite.value){
  showRegistration(true);
  history.replaceState(null,'',location.pathname);
 }
 invite.oninput=()=>{el('new-family').hidden=Boolean(invite.value);for(const key of ['name','child'])registration.elements[key].required=!invite.value;};invite.oninput();
 const session=await (await fetch('/api/session')).json();
 if(session.authenticated){
  if(location.pathname==='/'){location.replace('/carer.html'+location.hash);return;}
  await owner();
  const outcome=new URLSearchParams(location.search).get('calendar');
  if(outcome){
   bookingSection('owner-settings');el('google-panel').open=true;
   el('notice').textContent=outcome==='connected'?'Google Calendar connected. Review the selected calendars.':'Google Calendar could not be connected. Check your permissions and try again.';
   history.replaceState(null,'',location.pathname);
  }
  try{await calendarSettings();}catch(error){el('google-status').textContent=error.message;}
  return;
 }
 await client().catch(error=>{if(error.message==='Family sign-in required.')show('guest');else throw error;});
}
init().catch(e=>el('notice').textContent=e.message);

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
 list('calendar',data.open.filter(s=>!el('calendar-day').value||new Intl.DateTimeFormat('sv-SE',{timeZone:'Australia/Melbourne'}).format(new Date(s.start))===el('calendar-day').value),(box,s)=>{node('h3',box,period(s));node('p',box,'Deposit '+money(s.deposit));action(box,'Request booking',async()=>{await api('request',{id:s._id,deposit:s.deposit});await client();el('notice').textContent='Booking requested. Your reference is listed under Your bookings.';});},data.calendarError||'No available sessions.');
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
async function owner(){
 const data=await api('manage');csrf=data.csrf;show('owner');el('title').textContent='Booking management';
 const names=new Map(data.families.map(f=>[f._id,f.name])),accounts=new Map(data.accounts.map(a=>[a.familyId,a]));
 for(const form of ['invite','terms']){const select=el(form).elements.id;select.replaceChildren();for(const f of data.families.filter(f=>accounts.has(f._id)===(form==='terms')))select.add(new Option(f.name,f._id));}
 const terms=el('terms');const loadAgreement=()=>{const id=terms.elements.id.value,account=accounts.get(id);
  terms.elements.agreement.value=account?.agreement||'';
  const details=el('family-details');details.replaceChildren();
  if(account){node('p',details,'Emergency contact: '+account.emergency);for(const child of data.children.filter(c=>c.familyId===id))node('p',details,child.name+' · '+(account.childNotes?.[child._id]||'No care notes.'));}
 };terms.elements.id.onchange=loadAgreement;loadAgreement();
 list('requests',data.rows,(box,s)=>{node('h3',box,period(s));node('p',box,[states[s.status],names.get(s.familyId),accounts.get(s.familyId)?.phone,s.reference,s.deposit&&money(s.deposit)].filter(Boolean).join(' · '));
 const actions={available:[['withdraw','Withdraw session']],callback:[['approve','Interview complete · approve deposit'],['release','Decline and reopen']],deposit:[['paid','Confirm transfer received'],['release','Cancel and reopen']],confirmed:[]};
 for(const [key,label] of actions[s.status].filter(([key])=>key==='paid'||new Date(s.start)>new Date()))action(box,label,async()=>{await api('manage/action',{id:s._id,action:key});await owner();});
 },'No upcoming sessions.');
}
function form(id,path,done){el(id).onsubmit=async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;el('notice').textContent='';try{const result=await api(path,Object.fromEntries(new FormData(el(id))));await done(result);}catch(e){el('notice').textContent=e.message;}finally{button.disabled=false;}};}
for(const id of ['login','register'])form(id,id,async()=>{el(id).reset();await client();});
form('profile','profile',async()=>{await client();el('notice').textContent='Contacts saved.';});
form('slot','manage/slots',async()=>{el('slot').reset();await owner();el('notice').textContent='Session published.';});
form('terms','manage/agreement',async()=>{await owner();el('notice').textContent='Agreement saved.';});
form('invite','manage/invite',r=>{el('token').textContent='Share privately with this family. Invitation valid for 24 hours: '+location.origin+'/portal.html#invite='+r.token;});
el('week').onchange=()=>client().catch(e=>el('notice').textContent=e.message);
el('calendar-day').onchange=el('week').onchange;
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
   el('notice').textContent=outcome==='connected'?'Google Calendar connected. Review the selected calendars.':'Google Calendar could not be connected. Check your permissions and try again.';
   history.replaceState(null,'',location.pathname);
  }
  try{await calendarSettings();}catch(error){el('google-status').textContent=error.message;}
  return;
 }
 await client().catch(error=>{if(error.message==='Family sign-in required.')show('guest');else throw error;});
}
init().catch(e=>el('notice').textContent=e.message);

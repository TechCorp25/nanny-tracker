import {DateTime} from 'luxon';
export const TIME_ZONE='Australia/Melbourne';
export const SERVICES=['Daytime','Overnight Awake','Overnight Asleep'];
export const STATUSES=['Unpaid','Partially Paid','Paid'];
export const validDate=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&DateTime.fromISO(s,{zone:TIME_ZONE}).isValid;
export const validTime=s=>typeof s==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(s);
export function toCents(n,allowZero=false){
 const s=String(n??'');
 if(!/^(0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(s))throw new Error('Enter a valid dollar amount with up to two decimal places.');
 const [whole,part='']=s.split('.');
 const x=Number(whole)*100+Number(part.padEnd(2,'0'));
 if(!allowZero&&!x)throw new Error('Amount must be positive.');
 return x;
}
export function calculateShift({workDate,startTime,endTime,breakMinutes=0,rateCents}){
 if(!validDate(workDate)||!validTime(startTime)||!validTime(endTime))throw new Error('Invalid shift date or time.');
 if(startTime===endTime)throw new Error('Start and end must differ; split 24-hour shifts.');
 const start=DateTime.fromISO(workDate+'T'+startTime,{zone:TIME_ZONE});
 const endDate=endTime<startTime?start.plus({days:1}).toISODate():workDate;
 const end=DateTime.fromISO(endDate+'T'+endTime,{zone:TIME_ZONE});
 if(!start.isValid||!end.isValid||start.toFormat('HH:mm')!==startTime||end.toFormat('HH:mm')!==endTime)throw new Error('Invalid local time, possibly during daylight saving.');
 const total=Math.round(end.diff(start,'minutes').minutes),br=Number(breakMinutes||0);
 if(total<1||total>1440||!Number.isInteger(br)||br<0||br>=total)throw new Error('Shift must be 1–1440 minutes with a smaller nonnegative break.');
 if(!Number.isSafeInteger(rateCents)||rateCents<0)throw new Error('Invalid hourly rate.');
 const paid=total-br,wage=Math.round(paid*rateCents/60);
 const segments=[];let cursor=start;let allocated=0;
 while(cursor<end){
  const next=cursor.startOf('day').plus({days:1});
  const until=next<end?next:end;
  const minutes=until.diff(cursor,'minutes').minutes;
  const paidMinutes=minutes*paid/total;
  let share=Math.round(paidMinutes*rateCents/60);
  if(until.equals(end))share=wage-allocated;
  segments.push({date:cursor.toISODate(),paidMinutes,wageCents:share});
  allocated+=share;cursor=until;
 }
 return {startAt:start.toUTC().toJSDate(),endAt:end.toUTC().toJSDate(),paidMinutes:paid,wageCents:wage,segments};
}
export function weekOf(date){const d=DateTime.fromISO(date,{zone:TIME_ZONE});return d.minus({days:d.weekday-1}).toISODate();}
export const monthOf=date=>date.slice(0,7);
export function makeReport(shifts,expenses,payments){
 const weekly=new Map(),monthly=new Map();
 const ensure=(map,id,name,period)=>{const k=period+'|'+id;if(!map.has(k))map.set(k,{key:k,period,familyId:String(id),familyName:name,paidMinutes:0,wagesCents:0,expensesCents:0});return map.get(k);};
 for(const s of shifts)for(const seg of s.segments||[])for(const [map,p] of [[weekly,weekOf(seg.date)],[monthly,monthOf(seg.date)]]){
  const x=ensure(map,s.familyId,s.familyName,p);x.paidMinutes+=seg.paidMinutes;x.wagesCents+=seg.wageCents;
 }
 for(const e of expenses)for(const [map,p] of [[weekly,weekOf(e.purchaseDate)],[monthly,monthOf(e.purchaseDate)]]){
  ensure(map,e.familyId,e.familyName,p).expensesCents+=e.amountCents;
 }
 const status=new Map(payments.map(p=>[p.weekOf+'|'+p.familyId,p.status]));
 const output=(map,withStatus)=>[...map.values()].map(x=>({
  ...x,paidHours:Math.round(x.paidMinutes/60*100)/100,totalCents:x.wagesCents+x.expensesCents,
  ...(withStatus?{status:status.get(x.key)||'Unpaid'}:{})
 })).sort((a,b)=>b.period.localeCompare(a.period)||a.familyName.localeCompare(b.familyName));
 return {weekly:output(weekly,true),monthly:output(monthly,false)};
}

/** Generate a stable, unique, family-based rate code without changing earlier profiles. */
export function generateRateId(familyName,familyId,existingRates=[]){
 const stem=String(familyName??'').normalize('NFKD')
  .replace(/[\u0300-\u036f]/g,'').replace(/(?:[\s_-]+family)\s*$/i,'')
  .replace(/['’]/g,'').replace(/[^A-Za-z0-9]+/g,'-').replace(/^-+|-+$/g,'')
  .toUpperCase().slice(0,42).replace(/-+$/g,'')||'FAMILY';
 const owner=String(familyId??'');
 const owned=existingRates.filter(r=>String(r.familyId)===owner);
 const taken=new Set(existingRates.map(r=>String(r.rateId??'').toLowerCase()));
 const suffix=owner.replace(/[^A-Za-z0-9]/g,'').slice(-6).toUpperCase()||'NEW';
 const alternate=stem.slice(0,35)+'-'+suffix;
 const nextFor=prefix=>{
  const start=(prefix+'-v').toLowerCase();
  let version=owned.length+1;
  for(const r of owned){
   const code=String(r.rateId??'').toLowerCase();
   const tail=code.startsWith(start)?code.slice(start.length):'';
   if(/^[1-9]\d*$/.test(tail))version=Math.max(version,Number(tail)+1);
  }
  return prefix+'-v'+version;
 };
 const priorAlternate=owned.some(r=>new RegExp('^'+alternate+'-v\\d+$','i').test(String(r.rateId??'')));
 let prefix=priorAlternate?alternate:stem;
 let candidate=nextFor(prefix);
 if(prefix===stem&&taken.has(candidate.toLowerCase())){
  prefix=alternate;
  candidate=nextFor(prefix);
 }
 let attempts=0;
 while(taken.has(candidate.toLowerCase())&&attempts++<1000){
  const version=Number(candidate.match(/-v(\d+)$/)[1]);
  candidate=prefix+'-v'+(version+1);
 }
 if(taken.has(candidate.toLowerCase()))throw Error('Unable to allocate a unique rate ID.');
 return candidate;
}

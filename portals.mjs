import { makeDetails, money } from './details.mjs';
import { createHash } from 'node:crypto';

export const MAX_AGE_DAYS = 28; // Four weeks. No search may go further back.
export const PER_PORTAL = 10;   // Jobs kept from each portal in one search.
export const MAX_VALUES = 4;    // Values allowed in one field, because each adds Apify runs and cost.
const MAX_CHARGE_USD = 0.05;    // Hard spending cap for each actor run.
const PARALLEL_RUNS = 5;        // Apify's free plan allows five runs at the same time.
export const SUGGESTIONS = {
  location:['Mumbai','Navi Mumbai','Thane','Pune','Nashik','Nagpur','Bengaluru','Hyderabad','Chennai','Delhi','Gurugram','Noida','Ahmedabad','Vadodara','Kolkata'],
  experience:['Fresher','1 to 3','3 to 5','5 to 10','10+'],
  posted:['Less than 4 weeks','Less than 2 weeks','Less than 1 week','Less than 3 days','Less than 24 hours'],
};
const MAHARASHTRA = ['mumbai','thane','navi mumbai','pune','nashik','nagpur'];
const smallest = (options,days) => String(options.find(o=>o>=days) ?? options.at(-1));
const daysAgo = n => new Date(Date.now()-n*864e5).toISOString().slice(0,10);
const clean = v => String(v ?? '').replace(/\s+/g,' ').trim().slice(0,200);
function list(value, name) {
  const seen = new Map(clean(value).split(/[,;]/).map(v=>v.trim()).filter(Boolean).map(v=>[v.toLowerCase(),v]));
  if (seen.size > MAX_VALUES) throw Error(`Enter up to ${MAX_VALUES} values in ${name}. Each one adds to the Apify cost.`);
  return [...seen.values()];
}
// "1 to 4, 5-9, 10+, fresher" becomes [[1,4],[5,9],[10,50],[0,1]]. Empty or "any" means no filter.
export function parseExperience(value) {
  const parts = list(value,'Experience'); if (parts.some(p=>/^any\b/i.test(p))) return [];
  return parts.map(p=>{
    if (/fresher/i.test(p)) return [0,1];
    const m = p.match(/^(\d{1,2})\s*(?:(?:-|–|to)\s*(\d{1,2})|(\+|or more|and above))?\s*\+?\s*(?:years?|yrs?)?$/i);
    if (!m) throw Error(`Experience "${p}" is not clear. Write it like 1 to 4, 5 to 9, 10+ or Fresher.`);
    const from=Number(m[1]), to=m[2]!==undefined ? Number(m[2]) : m[3] || /\+/.test(p) ? 50 : from; return [Math.min(from,to),Math.max(from,to)];
  });
}
// Several periods can be entered. The longest one is used, because it includes the others.
export function parsePosted(value) {
  const parts = list(value || MAX_AGE_DAYS,'Posted'); if (!parts.length) return MAX_AGE_DAYS;
  return Math.max(...parts.map(p=>{
    const m = p.match(/^(?:(?:posted|within|in|the|less|than|under|last|past|up|to|<)\s*)*(\d{1,3})?\s*(hours?|hrs?|days?|weeks?|months?)?(?:\s*ago)?$/i);
    if (!m || (!m[1] && !m[2])) throw Error(`Posted "${p}" is not clear. Write it like less than 4 weeks or 10 days.`);
    const n = Number(m[1] ?? 1), unit = (m[2] ?? 'day').toLowerCase();
    const days = unit[0]==='h' ? Math.max(1,Math.ceil(n/24)) : unit[0]==='w' ? n*7 : unit[0]==='m' ? n*28 : n;
    if (days < 1 || days > MAX_AGE_DAYS) throw Error('Posted can be from 1 day up to 4 weeks.');
    return days;
  }));
}
// Accepts the search form, and searches saved by earlier versions.
export function makeQuery(x = {}) {
  const form = {keyword:clean(x.keyword),designation:clean(x.designation ?? x.role),experience:clean(x.experience==='any' ? '' : x.experience),location:clean(x.location ?? x.city),posted:clean(x.posted ?? (x.postedWithin ? `${x.postedWithin} days` : ''))||'Less than 4 weeks'};
  if (form.posted==='28 days') form.posted = 'Less than 4 weeks';
  const q = {form,keywords:list(form.keyword,'Keyword'),designations:list(form.designation,'Designation'),locations:list(form.location,'Location'),experience:parseExperience(form.experience),days:parsePosted(form.posted)};
  if (!q.keywords.length && !q.designations.length) throw Error('Enter a keyword or a designation.');
  if (!q.locations.length || q.locations.some(l=>!/^[\p{L}\p{M} .()/-]{2,60}$/u.test(l))) throw Error('Enter a location, for example Thane.');
  return q;
}
// Roles are what we search for: the designations, or the keywords when no designation is given.
const roles = q => q.designations.length ? q.designations : q.keywords;
const extra = (q,or) => !q.designations.length || !q.keywords.length ? '' : q.keywords.length===1 ? ` ${q.keywords[0]}` : ` (${q.keywords.join(` ${or} `)})`;
const span = q => q.experience.length ? [Math.min(...q.experience.map(e=>e[0])),Math.min(30,Math.max(...q.experience.map(e=>e[1])))] : null;

// Indeed mixes skills, job types and benefits in one list, and gives occupations from general to specific.
function indeedDetails(x) {
  const values = o => Object.values(o ?? {}), jobs = values(x.occupations), general = jobs.filter(o=>/occupations$/i.test(o)), not = new Set([...values(x.jobTypes),...values(x.benefits)]);
  return {text:x.description?.text ?? x.description,highlights:[money(x.baseSalary?.min,x.baseSalary?.max,x.baseSalary?.unitOfWork),...values(x.jobTypes),...values(x.benefits)],
    role:jobs.filter(o=>!general.includes(o) && o!=='Engineers'),roleCategory:general,industry:x.employer?.industry,skills:values(x.attributes).filter(a=>!not.has(a) && !/^(in-person|on-the-road|call employer|english|hindi|remote|hybrid work|no degree|day shift|.*years?$)/i.test(a))};
}
// runs() lists the actor runs one search needs. Some portals take several values at once, others need a run for each.
export const PORTALS = [
  // Naukri and foundit only return jobs matching every word, and Apna turns the words into a fixed page
  // address. They get the role only, and jobs that mention a keyword are then ranked first.
  { id:'naukri', name:'Naukri.com', actor:'blackfalcondata/naukri-jobs-feed',
    runs:q=>roles(q).map(role=>({input:{keyword:role,location:q.locations.join(', '),maxResults:roles(q).length>1?25:40,postedFrom:daysAgo(q.days),sortBy:'relevance',fetchDetails:true,...(span(q)&&{experienceMin:span(q)[0],experienceMax:span(q)[1]})}})),
    map:x=>({key:x.jobId ?? x.portalUrl,title:x.title,company:x.companyName,location:x.location,url:x.portalUrl,date:x.createdDate,experience:[x.minimumExperience,x.maximumExperience],about:[x.skills,x.descriptionSnippet,x.description],
      details:{text:x.descriptionHtml || x.description || x.descriptionSnippet,highlights:String(x.shortDescription ?? '').split('|'),role:x.jobRole,department:x.functionalArea,roleCategory:x.roleCategory,industry:x.industry,
        education:[...(x.educationUG ?? []),...(x.educationPG ?? [])],skills:[...(x.keySkills?.preferred ?? []),...(x.keySkills?.other ?? []),...(x.skills ?? [])]}}) },
  { id:'linkedin', name:'LinkedIn', actor:'valig/linkedin-jobs-scraper',
    runs:q=>roles(q).flatMap(role=>q.locations.map(l=>({input:{keywords:role+extra(q,'OR'),location:/india/i.test(l)?l:`${l}${MAHARASHTRA.includes(l.toLowerCase())?', Maharashtra':''}, India`,datePosted:{1:'r86400',7:'r604800',30:'r2592000'}[smallest([1,7,30],q.days)],limit:roles(q).length*q.locations.length>1?10:20}}))),
    map:x=>({key:x.id,title:x.title,company:x.companyName,location:x.location,url:x.url,date:x.postedDate,about:[x.description],
      details:{text:x.descriptionHtml || x.description,highlights:[x.salary && `Salary ${x.salary}`,x.contractType,x.experienceLevel!=='Not Applicable' && x.experienceLevel],industry:x.workType}}) },
  // Indeed offers 1, 3, 7 or 14 days, so 14 is its widest window.
  { id:'indeed', name:'Indeed India', actor:'valig/indeed-jobs-scraper',
    runs:q=>q.locations.map(l=>({location:l,input:{country:'in',title:(roles(q).length>1?`(${roles(q).map(r=>`"${r}"`).join(' or ')})`:roles(q)[0])+extra(q,'or'),location:l,datePosted:smallest([1,3,7,14],q.days),limit:20}})),
    map:(x,location)=>({key:x.key,title:x.title,company:x.employer?.name,location:x.location?.city ? [x.location.city,x.location.admin1Code].filter(Boolean).join(', ') : `${location} search area (exact city not given)`,url:x.url,date:x.datePublished ?? x.dateOnIndeed,expired:x.expired===true,about:[x.description?.text ?? x.description],
      details:indeedDetails(x)}) },
  { id:'foundit', name:'foundit', actor:'khadinakbar/foundit-jobs-scraper',
    runs:q=>[{input:{keywordList:roles(q),locationList:q.locations,country:'india',postedWithinDays:smallest([1,3,7,14,30],q.days),sortBy:'relevance',maxResults:roles(q).length*q.locations.length>1?19:15,includeJobDetails:true,...(span(q)&&{minExperienceYears:span(q)[0],maxExperienceYears:span(q)[1]})}}],
    map:x=>({key:x.jobId,title:x.title,company:x.companyName,location:x.location,url:x.jobUrl,date:x.postedAt,experience:x.experienceText?.match(/\d+/g),about:[x.skills,x.description],
      details:{text:x.description,highlights:[x.salaryText && `Salary ${x.salaryText}`,x.employmentType],department:x.functionalArea,industry:x.industry==='Other' ? '' : x.industry,skills:x.skills}}) },
  { id:'apna', name:'Apna', actor:'getascraper/apna-co-scraper',
    runs:q=>roles(q).map(role=>({input:{keyword:role,locations:q.locations,dateWithinDays:q.days,maxItems:roles(q).length>1?12:20,includeDetails:true,includeDescription:true,enrichEmails:false}})),
    map:x=>({key:x.job_id,title:x.title,company:x.company,location:x.location,url:x.canonical_url,date:x.created_on,expired:Date.parse(toDate(x.expiry) ?? '')<Date.now(),experience:/fresher/i.test(x.experience_in_years ?? '')?[0]:x.experience_months!=null?[Math.floor(x.experience_months/12)]:null,about:[x.skills,x.description_text],
      details:{text:x.description_text,highlights:[money(x.min_salary,x.max_salary,{monthly:'month',yearly:'year'}[x.salary_type] ?? ''),...(x.ui_tags ?? [])],roleCategory:x.category,industry:x.industry,education:x.education,skills:x.skills}}) },
];

const flat = x => (Array.isArray(x)?x:[x]).flat(3).map(v=>v && typeof v==='object' ? JSON.stringify(v) : v ?? '').join(' ').replace(/<[^>]*>/g,' ').toLowerCase();
// Returns [min, max] years. A missing maximum means "or more". Returns null when nothing is stated.
export function readExperience(years, about = '') {
  const nums = (years ?? []).filter(v=>v!==null && v!==undefined && v!=='').map(Number).filter(n=>n>=0 && n<=50);
  if (nums.length) return [nums[0],nums[1] ?? null];
  // Only trust a number of years that is written close to the word "experience".
  const m = about.match(/experience[^.\n]{0,40}?\b(\d{1,2})\s*(?:(?:-|–|to)\s*(\d{1,2}))?\s*\+?\s*(?:years?|yrs?)/i) ?? about.match(/\b(\d{1,2})\s*(?:(?:-|–|to)\s*(\d{1,2}))?\s*\+?\s*(?:years?|yrs?)[^.\n]{0,40}?experience/i);
  return m && Number(m[1])<=30 && (Number(m[1]) || m[2]) ? [Number(m[1]),m[2] ? Number(m[2]) : null] : null;
}
// Job range [min,max] against the wanted ranges. Any overlap is enough, and unknown experience is kept.
export function experienceFits(range, wanted) {
  return !range || !wanted.length || wanted.some(([min,max])=>range[0]<=max && (range[1] ?? 99)>=min);
}
const experienceText = r => !r ? 'Not stated' : r[1]===null ? (r[0]===0?'Fresher':`${r[0]}+ years`) : r[0]===r[1] ? `${r[0]} years` : `${r[0]}-${r[1]} years`;
const terms = s => s.toLowerCase().match(/[\p{L}\p{N}+#.]+/gu) ?? [];
const hasWord = (text,w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}(?![\\p{L}\\p{N}])`,'u').test(text);
const hasAll = (text,phrase) => terms(phrase).every(w=>hasWord(text,w));
const GENERIC = /^(engineer|senior|junior|sr\.?|jr\.?)$/;
const roleInTitle = (title,role) => { const w=terms(role).filter(x=>!GENERIC.test(x)); return w.length ? w.every(x=>hasWord(title,x)) : hasAll(title,role); };

// At most PARALLEL_RUNS actor runs at once, across all portals.
let active = 0; const waiting = [];
async function slot(work) {
  if (active >= PARALLEL_RUNS) await new Promise(ok=>waiting.push(ok)); else active++;
  try { return await work(); } finally { const next=waiting.shift(); if (next) next(); else active--; }
}

export function safeUrl(value) {
  try { const u = new URL(value); if (u.protocol === 'https:' || u.protocol === 'http:') return u.href; } catch {} return '';
}
export function classify(title) {
  const t = title.toLowerCase();
  const rank = /\b(intern|internship|trainee|fresher|graduate|apprentice|entry.level)\b/.test(t) ? 4 : /\b(director|head of|chief|principal|consultant|vice president|vp)\b/.test(t) ? 1 : /\b(senior|lead|manager|staff|architect|sr\.?|supervisor)\b/.test(t) ? 2 : 3;
  const rules = [['Civil & Construction',/\bcivil\b|structural|construction|site engineer|survey/],['Mechanical & Manufacturing',/mechanical|manufactur|production|maintenance|piping|fabrication|hvac|\bcad\b|\bcnc\b|automotive/],['Electrical & Electronics',/electrical|electronics|embedded|instrumentation|semiconductor/],['Chemical & Process',/chemical|process engineer/],['Data & AI',/data engineer|data scien|machine learning|\bai\b|data analyst/],['Software & IT',/software|developer|devops|cloud|cyber|network engineer|frontend|backend|full.stack|programmer|\bsre\b|\bsde\b/]];
  return {rank, category: rules.find(([,p])=>p.test(t))?.[0] ?? 'Other / Review'};
}
export function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  let v = /^\d+$/.test(String(value)) ? Number(value) : value;
  if (typeof v === 'number' && v < 1e11) v *= 1000; // Seconds to milliseconds.
  const d = new Date(v); return isNaN(d) ? null : d.toISOString();
}
// A job without a readable posting date is not accepted, because its age cannot be proven.
export function isFresh(date, now = Date.now(), days = MAX_AGE_DAYS) {
  const t = Date.parse(date ?? ''); return !isNaN(t) && now - t < days * 864e5 && t - now < 2 * 864e5;
}
const hash = x => createHash('sha256').update(x).digest('hex').slice(0,24);
const text = (x,n=200) => String(x ?? '').replace(/\s+/g,' ').trim().slice(0,n);
export function makeJob(provider, raw) {
  const title = text(raw.title), url = safeUrl(raw.url); if (!title || !url) return null;
  const now = new Date().toISOString();
  return {id:hash(`${provider}:${raw.key ?? url}`),title,company:text(raw.company)||'Not listed',location:text(raw.location)||'Not listed',experience:raw.experienceText ?? '',url,...(({description,...d})=>({description,details:d}))(makeDetails(raw.details ?? {text:raw.description})),...classify(title),provider,sourceDate:toDate(raw.date),status:'pending',firstSeen:now,lastSeen:now};
}
async function runActor(actor, input, token, fetcher) {
  const url = `https://api.apify.com/v2/acts/${actor.replace('/','~')}/run-sync-get-dataset-items?clean=true&timeout=240&maxTotalChargeUsd=${MAX_CHARGE_USD}`;
  const response = await fetcher(url,{method:'POST',signal:AbortSignal.timeout(270000),headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify(input)});
  if (!response.ok) { const b = await response.json().catch(()=>({})); throw Error(response.status === 401 ? 'Apify did not accept the token. Check APIFY_TOKEN in the .env file.' : text(b.error?.message) || `Apify returned HTTP ${response.status}`); }
  const items = await response.json(); if (!Array.isArray(items)) throw Error('Unexpected Apify response');
  return items;
}
export async function searchPortal(portal, query, token, fetcher = fetch) {
  const runs = portal.runs(query);
  const done = await Promise.allSettled(runs.map(r=>slot(()=>runActor(portal.actor,r.input,token,fetcher))));
  if (done.every(d=>d.status==='rejected')) throw done[0].reason;
  const seen = new Set(), groups = new Map(); let returned = 0, matched = 0;
  const places = [...query.locations].sort((a,b)=>b.length-a.length); // "Navi Mumbai" before "Mumbai".
  done.forEach((d,i)=>{ for (const x of d.status==='fulfilled' ? d.value : []) {
    const raw = portal.map(x,runs[i].location), key = String(raw.key ?? raw.url); if (seen.has(key)) continue; seen.add(key); returned++;
    if (raw.expired) continue; // The portal itself says it has closed.
    const about = flat(raw.about), range = readExperience(raw.experience,about);
    const job = makeJob(portal.id,{...raw,experienceText:experienceText(range)});
    if (!job || !isFresh(job.sourceDate,Date.now(),query.days) || !experienceFits(range,query.experience)) continue;
    matched++;
    const title = job.title.toLowerCase(), place = places.find(l=>job.location.toLowerCase().includes(l.toLowerCase())), role = query.designations.find(r=>roleInTitle(title,r));
    if (query.keywords.length) job.keywordsFound = query.keywords.filter(k=>hasAll(`${title} ${about}`,k));
    const group = `${role ?? ''}|${place ?? ''}`, score = (job.keywordsFound?.length ? 4+job.keywordsFound.length : 0)+(range ? 0.5 : 0);
    groups.set(group,[...(groups.get(group) ?? []),{job,score,role:!!role}]);
  }});
  // Take turns between the designation and location groups, so that one of them cannot fill the whole list.
  const ranked = [...groups.values()].flatMap(g=>g.sort((a,b)=>b.score-a.score).map((x,turn)=>({...x,turn})));
  const tier = x => query.designations.length && !x.role ? 1 : 0;
  ranked.sort((a,b)=>tier(a)-tier(b) || a.turn-b.turn || b.score-a.score);
  const failed = done.filter(d=>d.status==='rejected');
  return {returned,matched,jobs:ranked.slice(0,PER_PORTAL).map(r=>r.job),warning:failed.length ? `${failed.length} of ${runs.length} searches failed: ${failed[0].reason.message}` : ''};
}
export function mergeJobs(existing, incoming) {
  const known = new Map(existing.map(j=>[j.id,j])); let added=0, updated=0;
  for (const job of incoming) { const old=known.get(job.id); if (old) { known.set(job.id,{...job,status:old.status,rank:old.rank,category:old.category,firstSeen:old.firstSeen,reviewedAt:old.reviewedAt}); updated++; } else { known.set(job.id,job); added++; } }
  return {jobs:[...known.values()],added,updated};
}

// ---- Remove duplicate jobs ----
// The same job has the same link, or the same title and company with no conflict in city or experience.
const plain = s => String(s ?? '').toLowerCase().replace(/&/g,' and ').replace(/[^\p{L}\p{M}\p{N}+#]+/gu,' ').trim();
const companyName = s => { const n=plain(s).replace(/\b(private|pvt|limited|ltd|llp|inc|india|in)\b/g,' ').replace(/\s+/g,' ').trim(); return /^(|not listed|confidential.*|company name confidential|client of .*)$/.test(n) ? '' : n; };
const linkKey = s => { try { const u=new URL(s), id=u.searchParams.get('jk'); return u.hostname.replace(/^www\./,'')+u.pathname.replace(/\/$/,'')+(id ? `?jk=${id}` : /\d/.test(u.pathname) ? '' : u.search); } catch { return s; } };
const CITIES = [...SUGGESTIONS.location.map(c=>c.toLowerCase()).filter(c=>c!=='mumbai'),'bangalore','gurgaon','bhiwandi','kalyan','panvel'];
const SAME_CITY = {bangalore:'bengaluru',gurgaon:'gurugram'};
// Empty when the exact city is not known, for example "Mumbai Metropolitan Region".
function citiesOf(location) {
  const l = String(location ?? '').toLowerCase(); if (/search area|metropolitan|not listed/.test(l)) return [];
  const found = CITIES.filter(c=>l.includes(c)).map(c=>SAME_CITY[c] ?? c);
  if (/mumbai|bombay/.test(l.replaceAll('navi mumbai',''))) found.push('mumbai');
  return found;
}
const yearsOf = s => { const n=String(s ?? '').match(/\d+/g)?.map(Number); return n ? [n[0],n[1] ?? 99] : null; };
export function sameJob(a, b) {
  if (linkKey(a.url)===linkKey(b.url)) return true;
  const company = companyName(a.company); if (!company || company!==companyName(b.company) || plain(a.title)!==plain(b.title)) return false;
  const x = citiesOf(a.location), y = citiesOf(b.location); if (x.length && y.length && !x.some(c=>y.includes(c))) return false;
  const e = yearsOf(a.experience), f = yearsOf(b.experience); return !e || !f || (e[0]<=f[1] && f[0]<=e[1]);
}
// Keeps the most useful copy. Jobs that were reviewed or added by hand are never removed.
export function removeDuplicates(jobs) {
  const safe = j => j.status!=='pending' || j.provider==='manual';
  const value = j => (safe(j) ? 100 : 0)+(j.keywordsFound?.length ?? 0)*4+(citiesOf(j.location).length ? 2 : 0)+(/\d/.test(j.experience ?? '') ? 1 : 0);
  const kept = [], removed = [];
  for (const job of [...jobs].sort((a,b)=>value(b)-value(a) || String(b.sourceDate).localeCompare(String(a.sourceDate)))) {
    const copy = safe(job) ? null : kept.find(k=>sameJob(k,job));
    if (copy) removed.push({job,copy}); else kept.push(job);
  }
  const ids = new Set(kept.map(j=>j.id)); return {jobs:jobs.filter(j=>ids.has(j.id)),removed};
}

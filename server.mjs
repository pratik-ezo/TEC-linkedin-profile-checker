import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DETAIL_FIELDS } from './details.mjs';
import { PORTALS, SUGGESTIONS, makeQuery, PER_PORTAL, MAX_AGE_DAYS, searchPortal, makeJob, mergeJobs, removeDuplicates, safeUrl, isFresh } from './portals.mjs';
import { createLinkedin } from './linkedin.mjs';

const root=path.dirname(fileURLToPath(import.meta.url));
const port=Number(process.env.PORT || 3030);
const dataFile=path.join(process.env.TEC_DATA_DIR || path.join(root,'data'),'store.json');
let data={jobs:[],runs:[],search:{designation:'Mechanical Engineer',location:'Mumbai'},disabled:[]};
await fs.mkdir(path.dirname(dataFile),{recursive:true});
try{data={...data,...JSON.parse(await fs.readFile(dataFile,'utf8'))}}catch(e){if(e.code!=='ENOENT')throw e;}
let saving=Promise.resolve(), collecting=false;
function save(){const snapshot=JSON.stringify(data,null,2); saving=saving.catch(()=>{}).then(async()=>{await fs.writeFile(dataFile+'.tmp',snapshot);await fs.rename(dataFile+'.tmp',dataFile)});return saving;}
const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
async function body(req){const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>1000000)throw Error('Request is too large');chunks.push(c)}return JSON.parse(Buffer.concat(chunks).toString()||'{}')}
// Read on every search, so the token can be added without restarting.
async function apifyToken(){if(process.env.APIFY_TOKEN)return process.env.APIFY_TOKEN;try{return (await fs.readFile(path.join(root,'.env'),'utf8')).match(/^\s*(?:\uFEFF)?APIFY_TOKEN\s*=\s*["']?([^\s"']+)/m)?.[1]||'';}catch{return '';}}
async function collect(request){
  if(collecting) throw Error('A search is already running.');
  const has=['keyword','designation','role'].some(k=>k in request);
  const query=makeQuery(has?request:data.search);
  const portals=PORTALS.filter(p=>!data.disabled.includes(p.id)); if(!portals.length) throw Error('Turn on at least one job portal.');
  collecting=true;
  try{
    const token=await apifyToken(); if(!token) throw Error('Add your Apify API token to the .env file first.');
    const run={id:Date.now().toString(),startedAt:new Date().toISOString(),...query.form,added:0,updated:0,sources:[]};
    const results=await Promise.allSettled(portals.map(p=>searchPortal(p,query,token)));
    results.forEach((r,i)=>{const name=portals[i].name;if(r.status==='rejected'){run.sources.push({company:name,status:'error',message:r.reason.message});return;}
      const m=mergeJobs(data.jobs,r.value.jobs);data.jobs=m.jobs;run.added+=m.added;run.updated+=m.updated;run.sources.push({company:name,status:'ok',found:r.value.jobs.length,skipped:r.value.returned-r.value.matched,...(r.value.warning&&{warning:r.value.warning})});});
    data.jobs=data.jobs.filter(j=>j.provider==='manual'||j.status!=='pending'||isFresh(j.sourceDate));
    data.search=query.form;run.finishedAt=new Date().toISOString();run.status=run.sources.every(s=>s.status==='ok'&&!s.warning)?'success':run.sources.every(s=>s.status==='error')?'failed':'partial';
    data.runs.unshift(run);data.runs=data.runs.slice(0,100);await save();return run;
  }finally{collecting=false;}
}
async function dedupe(){
  if(collecting) throw Error('A search is still running. Try again when it finishes.');
  const r=removeDuplicates(data.jobs), brief=({title,company,location,provider,url})=>({title,company,location,provider,url});
  const list=r.removed.map(({job,copy})=>({...brief(job),kept:brief(copy)}));
  data.jobs=r.jobs; if(data.runs[0]) data.runs[0].duplicates=[...(data.runs[0].duplicates??[]),...list];
  await save(); return {removed:list.length,remaining:data.jobs.length,duplicates:list};
}
const exportable=()=>data.jobs.filter(j=>j.status==='approved'&&(j.provider==='manual'||isFresh(j.sourceDate)));
const linkedin=await createLinkedin({root,dataDir:path.dirname(dataFile),port});
const server=http.createServer(async(req,res)=>{
  try{
    const u=new URL(req.url,`http://localhost:${port}`), p=u.pathname, method=req.method;
    if(method!=='GET' && req.headers.origin && ![`http://localhost:${port}`,`http://127.0.0.1:${port}`].includes(req.headers.origin)) return json(res,403,{error:'Origin not permitted'});
    if(p.startsWith('/api/linkedin/'))return await linkedin(req,res,u,{json,body});
    if(p==='/api/state'&&method==='GET')return json(res,200,{...data,collecting,tokenSet:!!await apifyToken(),search:makeQuery(data.search).form,suggestions:SUGGESTIONS,detailFields:DETAIL_FIELDS,limits:{perPortal:PER_PORTAL,maxAgeDays:MAX_AGE_DAYS},portals:PORTALS.map(({id,name,actor})=>({id,name,actor,enabled:!data.disabled.includes(id)}))});
    if(p==='/api/portal-status'&&method==='POST'){const b=await body(req);if(!PORTALS.some(x=>x.id===b.id))return json(res,404,{error:'Portal not found'});data.disabled=data.disabled.filter(x=>x!==b.id);if(!b.enabled)data.disabled.push(b.id);await save();return json(res,200,{ok:true});}
    if(p==='/api/collect'&&method==='POST'){if(collecting)return json(res,409,{error:'Collection already running'});return json(res,200,await collect(await body(req)));}
    if(p==='/api/remove-duplicates'&&method==='POST')return json(res,200,await dedupe());
    if(p==='/api/manual'&&method==='POST'){const b=await body(req);const title=String(b.title??'').trim(),company=String(b.company??'').trim(),url=safeUrl(b.url);if(!title||!company||!url)throw Error('Title, company and an HTTP(S) application link are required.');const job=makeJob('manual',{title,company,url,location:b.location,description:b.description,date:new Date().toISOString()});const merged=mergeJobs(data.jobs,[job]);data.jobs=merged.jobs;await save();return json(res,201,job);}
    if(p==='/api/review'&&method==='POST'){const b=await body(req),job=data.jobs.find(j=>j.id===b.id);if(!job)return json(res,404,{error:'Job not found'});if(!['pending','approved','rejected'].includes(b.status))throw Error('Invalid status');if(b.status==='approved'&&!safeUrl(job.url))throw Error('Job cannot be approved');job.status=b.status;if([1,2,3,4].includes(Number(b.rank)))job.rank=Number(b.rank);if(typeof b.category==='string'&&b.category.trim())job.category=b.category.slice(0,100);job.reviewedAt=new Date().toISOString();await save();return json(res,200,job);}
    if(p==='/api/approved'&&method==='GET'){return json(res,200,exportable().map(({id,title,company,location,url,experience,description,details,rank,category,sourceDate,firstSeen,lastSeen})=>({id,title,designation:title,company,location,url,experience,...details,description,rank,category,sourceDate,firstSeen,lastSeen})));}
    if(p==='/api/export.csv'&&method==='GET'){const rows=u.searchParams.get('all')==='1'?data.jobs.filter(j=>j.status!=='rejected'):exportable();const fields=['url','title','company','location','experience','provider','sourceDate','rank','category'];const more=DETAIL_FIELDS.filter(([k])=>k!=='experience');const cell=(j,k)=>{const v=k==='designation'?j.title:k==='description'?j.description:j.details?.[k];return Array.isArray(v)?v.join('\n'):v};const esc=v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"';res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="tec-jobs.csv"'});return res.end('\uFEFF'+[[...fields,...more.map(([,label])=>label)].join(','),...rows.map(j=>[...fields.map(f=>esc(j[f])),...more.map(([k])=>esc(cell(j,k)))].join(','))].join('\r\n'));}
    const files={'/':'index.html','/app.js':'app.js','/styles.css':'styles.css','/linkedin.js':'linkedin.js','/linkedin.css':'linkedin.css'};
    if(method==='GET'&&files[p]){const f=files[p];res.writeHead(200,{'Content-Type':f.endsWith('.html')?'text/html; charset=utf-8':f.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'"});return res.end(await fs.readFile(path.join(root,'public',f)));}
    return json(res,404,{error:'Not found'});
  }catch(e){return json(res,400,{error:e.message});}
});
server.listen(port,'127.0.0.1',()=>console.log(`Top Engineers Club Job Finder: http://127.0.0.1:${port}`));

import { makeDetails, toLines } from './details.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PORTALS, removeDuplicates, sameJob, makeQuery, parseExperience, parsePosted, readExperience, experienceFits, classify, toDate, isFresh, makeJob, mergeJobs, searchPortal } from './portals.mjs';
const day=864e5, ago=n=>new Date(Date.now()-n*day).toISOString();
const samples={
  naukri:d=>({id:'1',title:'Site Engineer',portalUrl:'https://www.naukri.com/job-1',companyName:'A',location:'Mumbai',createdDate:d}),
  linkedin:d=>({id:'1',title:'Site Engineer',url:'https://www.linkedin.com/jobs/view/1',companyName:'A',location:'Mumbai',postedDate:d.slice(0,10)}),
  indeed:d=>({key:'1',title:'Site Engineer',url:'https://in.indeed.com/viewjob?jk=1',employer:{name:'A'},location:{city:'Mumbai',admin1Code:'MH'},datePublished:d}),
  foundit:d=>({jobId:'1',title:'Site Engineer',jobUrl:'https://www.foundit.in/job/1',companyName:'A',location:'Mumbai',postedAt:d}),
  apna:d=>({job_id:1,title:'Site Engineer',canonical_url:'https://apna.co/job/1',company:'A',location:'Mumbai',created_on:d}),
};
for (const p of PORTALS) test(`${p.name}: maps fields, sends the token in a header, drops jobs of four weeks or more`,async()=>{
  let call; const fetcher=async(u,o)=>{call={u,o};return{ok:true,json:async()=>[samples[p.id](ago(2)),{...samples[p.id](ago(29)),id:'2',key:'2',jobId:'2',job_id:2}]}};
  const r=await searchPortal(p,makeQuery({designation:'Civil Engineer',location:'Mumbai'}),'secret',fetcher);
  assert.equal(r.returned,2);assert.equal(r.jobs.length,1);
  const j=r.jobs[0];assert.equal(j.company,'A');assert.match(j.location,/Mumbai/);assert.ok(j.url.startsWith('https://'));
  assert.ok(!call.u.includes('secret'));assert.equal(call.o.headers.Authorization,'Bearer secret');assert.ok(call.o.body.includes('Civil Engineer')&&call.o.body.includes('Mumbai'));
});
test('date rules',()=>{assert.ok(isFresh(ago(27)));assert.ok(!isFresh(ago(28)));assert.ok(!isFresh(ago(4),Date.now(),3));assert.ok(!isFresh(null));assert.equal(toDate(1778580178),toDate(1778580178000));assert.equal(toDate('unknown'),null);});
test('blocks unsafe links',()=>assert.equal(makeJob('naukri',{title:'x',url:'javascript:alert(1)'}),null));
test('repeat search keeps your review',()=>{const j=makeJob('naukri',{key:1,title:'Engineer',url:'https://a.b/1'});const s=mergeJobs([],[j]).jobs;s[0].status='approved';const r=mergeJobs(s,[makeJob('naukri',{key:1,title:'Engineer',url:'https://a.b/1'})]);assert.equal(r.added,0);assert.equal(r.jobs[0].status,'approved');});
test('suggests rank and discipline',()=>assert.deepEqual(classify('Graduate Mechanical Engineer'),{rank:4,category:'Mechanical & Manufacturing'}));
test('reports a rejected token clearly',()=>assert.rejects(searchPortal(PORTALS[0],makeQuery({role:'x',city:'Pune'}),'bad',async()=>({ok:false,status:401,json:async()=>({})})),/APIFY_TOKEN/));
test('search form is validated and old searches still work',()=>{
  assert.equal(makeQuery({role:'Civil Engineer',city:'Thane'}).form.designation,'Civil Engineer');
  for(const bad of [{location:'Thane'},{keyword:'x'},{keyword:'x',location:'<b>'},{keyword:'x',location:'Pune',experience:'zz'},{keyword:'x',location:'Pune',postedWithin:60},{keyword:'a,b,c,d,e',location:'Pune'}])assert.throws(()=>makeQuery(bad));
});
test('reads experience without guessing',()=>{
  assert.deepEqual(readExperience(['2','5']),[2,5]);assert.deepEqual(readExperience([2]),[2,null]);
  assert.deepEqual(readExperience(null,'minimum 3 years of experience in sites'),[3,null]);
  assert.deepEqual(readExperience(null,'experience: 4 to 6 yrs'),[4,6]);
  assert.equal(readExperience(null,'a company with 25 years of history. good communication.'),null);
});
test('experience filter',()=>{const w=parseExperience('1 to 4, 5 to 9');assert.deepEqual(w,[[1,4],[5,9]]);assert.ok(experienceFits([8,12],w));assert.ok(!experienceFits([10,15],w));assert.ok(!experienceFits([5,null],parseExperience('Fresher')));assert.ok(experienceFits(null,w));assert.deepEqual(parseExperience('10+, 3-5 years, 2'),[[10,50],[3,5],[2,2]]);assert.deepEqual(parseExperience(''),[]);assert.throws(()=>parseExperience('lots'));});
test('posting period uses the longest value',()=>{assert.equal(parsePosted('less than 4 weeks , less than 2 weeks'),28);assert.equal(parsePosted('Less than 24 hours'),1);assert.equal(parsePosted('10 days'),10);assert.equal(parsePosted(''),28);assert.throws(()=>parsePosted('2 months'));assert.throws(()=>parsePosted('soon'));});
test('your example becomes the right searches',()=>{
  const q=makeQuery({keyword:'autocad , HVAC',designation:'Civil engineer , Quality engineer',experience:'1 to 4, 5 to 9',location:'mumbai , navi mumbai , Thane',posted:'less than 4 weeks , less than 2 weeks'});
  const n=Object.fromEntries(PORTALS.map(p=>[p.id,p.runs(q).map(r=>r.input)]));
  assert.deepEqual(Object.values(n).map(r=>r.length),[2,6,3,1,2]);
  assert.equal(n.linkedin[1].keywords,'Civil engineer (autocad OR HVAC)');assert.equal(n.linkedin[1].location,'navi mumbai, Maharashtra, India');
  assert.equal(n.indeed[0].title,'("Civil engineer" or "Quality engineer") (autocad or HVAC)');assert.deepEqual([n.naukri[0].experienceMin,n.naukri[0].experienceMax],[1,9]);
});
test('never starts more than five runs at once and shares places between designations',async()=>{
  let now=0,most=0;const q=makeQuery({designation:'Civil Engineer, Quality Engineer',location:'Mumbai, Thane, Pune'});let id=0;
  const fetcher=async(u,o)=>{now++;most=Math.max(most,now);await new Promise(r=>setTimeout(r,5));now--;const role=JSON.parse(o.body).keywords;const n=role?.startsWith('Civil')?10:2;return{ok:true,json:async()=>Array.from({length:n},()=>({id:++id,title:role??'x',url:'https://a.b/'+id,companyName:'A',location:'Mumbai',postedDate:ago(1)}))}};
  const rs=await Promise.all(PORTALS.map(p=>searchPortal(p,q,'t',fetcher)));assert.equal(most,5);
  const titles=rs[1].jobs.map(j=>j.title);assert.equal(titles.length,10);assert.equal(titles.filter(t=>t.startsWith('Quality')).length,5);
});
test('one failed run does not lose the others',async()=>{let n=0;const r=await searchPortal(PORTALS[0],makeQuery({designation:'Civil Engineer, Quality Engineer',location:'Thane'}),'t',async()=>n++?{ok:false,status:500,json:async()=>({})}:{ok:true,json:async()=>[samples.naukri(ago(1))]});assert.equal(r.jobs.length,1);assert.match(r.warning,/1 of 2/);});
test('filters by experience and puts keyword matches first',async()=>{
  const job=(jobId,min,max,skills)=>({jobId,title:'Civil Engineer',portalUrl:'https://www.naukri.com/'+jobId,companyName:'A',location:'Thane',createdDate:ago(1),minimumExperience:min,maximumExperience:max,skills});
  const r=await searchPortal(PORTALS[0],makeQuery({keyword:'AutoCAD',designation:'Civil Engineer',experience:'1 to 3',location:'Thane'}),'t',async()=>({ok:true,json:async()=>[job('a',2,4,['Billing']),job('b',8,12,['AutoCAD']),job('c',1,3,['AutoCAD'])]}));
  assert.equal(r.matched,2);assert.deepEqual(r.jobs.map(j=>[j.keywordsFound,j.experience]),[[['AutoCAD'],'1-3 years'],[[],'2-4 years']]);
});
test('jobs the portal marks as expired are left out',async()=>{
  const x=samples.indeed(ago(1));const r=await searchPortal(PORTALS.find(p=>p.id==='indeed'),makeQuery({designation:'Site Engineer',location:'Mumbai'}),'t',async()=>({ok:true,json:async()=>[{...x,expired:true},{...x,key:'2'}]}));
  assert.equal(r.jobs.length,1);
});
test('duplicates: same job on two portals, but not different cities, levels or unnamed companies',()=>{
  const j=(o={})=>({id:String(Math.random()),title:'Civil Engineer - Iscodes',company:'Ani Integrated Services Ltd',location:'Mumbai, India',experience:'',url:'https://a.b/'+Math.random(),status:'pending',provider:'x',sourceDate:'2026-12-20',...o});
  assert.ok(sameJob(j(),j({title:'civil engineer – ISCODES',company:'ani integrated services pvt. ltd.',location:'Mumbai Metropolitan Region'})));
  for(const o of [{location:'Navi Mumbai'},{company:'Other'},{title:'Site Engineer'}])assert.ok(!sameJob(j(),j(o)),JSON.stringify(o));
  assert.ok(!sameJob(j({experience:'1-3 years'}),j({experience:'8+ years'})));assert.ok(!sameJob(j({company:'Not listed'}),j({company:'Not listed'})));
  assert.ok(sameJob(j({url:'https://www.a.b/job-123?src=x'}),j({title:'Z',url:'https://a.b/job-123'})));assert.ok(!sameJob(j({title:'Y',url:'https://in.indeed.com/viewjob?jk=1a'}),j({url:'https://in.indeed.com/viewjob?jk=2b'})));
  const jobs=[j({id:'p'}),j({id:'r',status:'rejected'}),j({id:'a',status:'approved'}),j({id:'m',provider:'manual'}),j({id:'n',location:'Thane'})];
  assert.deepEqual(removeDuplicates(jobs).jobs.map(x=>x.id),['r','a','m','n']);
});
test('details are read from headings in HTML and Markdown job text',()=>{
  const html='<p><strong>About us</strong></p><p>We build.</p><p><strong>Key Responsibilities:</strong></p><ul><li>Supervise site &amp; crew</li><li>Quality: check slabs</li></ul><strong>Qualifications</strong><ul><li>Diploma in Civil Engineering</li></ul><p>Location: Thane</p><p>Ignore this</p>';
  const a=makeDetails({text:html});assert.deepEqual(a.responsibilities,['Supervise site & crew','Quality: check slabs']);assert.deepEqual(a.knowledge,['Diploma in Civil Engineering']);assert.equal(a.education,'Diploma in Civil Engineering');assert.match(a.description,/We build/);
  const b=makeDetails({text:'*Core responsibilities:*\n\n* Run QA\n\n*Education:* B.E. Civil\n\n*Key Skills:* AutoCAD, MS Excel\n\n*Benefits:*\n* Lunch'});assert.deepEqual(b.responsibilities,['Run QA']);assert.equal(b.education,'B.E. Civil');assert.deepEqual(b.skills,['AutoCAD','MS Excel']);
});
test('details missing from a job stay empty',()=>{const d=makeDetails({text:'We will be in touch. Master plan work.',highlights:[false,null,'Full-time']});assert.deepEqual(d.highlights,['Full-time']);assert.equal(d.education,'');assert.equal(d.role,'');assert.deepEqual(d.responsibilities,[]);assert.deepEqual(makeDetails({}).skills,[]);assert.deepEqual(toLines('<script>x</script>'),['x']);});

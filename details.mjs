// Turns the text and fields a portal publishes into the job details shown in the dashboard.
// Nothing is guessed: a field stays empty when the portal or the job text does not state it.
export const DETAIL_FIELDS = [
  ['highlights','Job highlights'],['designation','Designation'],['role','Role'],['department','Department'],['roleCategory','Role category'],['industry','Industry'],
  ['experience','Experience'],['education','Education'],['skills','Key skills'],['responsibilities','Key responsibilities'],['knowledge','Knowledge requirements'],['description','Job description'],
];
const ENTITIES = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',ndash:'–',mdash:'—',bull:'•',rsquo:'’',lsquo:'‘'};
// HTML or Markdown to plain lines. List items start with "- ".
export function toLines(value) {
  return String(value ?? '')
    .replace(/<li[^>]*>/gi,'\n- ').replace(/<(br|\/p|p|\/li|\/?ul|\/?ol|\/?div|\/?h\d)\b[^>]*>/gi,'\n').replace(/<\/?[a-z][^>]*>/gi,'')
    .replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Math.min(Number(n),0x10ffff))).replace(/&([a-z]+);/gi,(m,n)=>ENTITIES[n.toLowerCase()] ?? m)
    .split(/\r?\n/).map(l=>l.replace(/\s+/g,' ').trim().replace(/^(?:[*•·●▪⮚➢►✓✔o-]\s+|[•●▪⮚➢►✓✔]\s*)+/u,'- ').replace(/\\([^\w\s])/g,'$1').replace(/\*+|__+|^#+\s*/g,'').trim()).filter(l=>/[\p{L}\p{N}]/u.test(l));
}
const KINDS = [
  ['highlights',/highlights/],
  ['education',/^(minimum |required |preferred )?(education\w*|academic\w*)\b/],
  ['responsibilities',/responsib|respons\w*t[il]+es|\bduties\b|accountabilit|what you.{0,4}ll (do|be doing)|what you will (do|be doing)|^(your role|role description|scope of work|the role)$/],
  ['skills',/^((key|core|technical|required|top|must have|primary) )*skills?( required| set)?$/],
  ['other',/^what to bring|^(age|selection) /],
  ['knowledge',/requirement|qualification|\bskills?\b|competenc|knowledge|what (you|we).{0,12}(need|bring|look)|^about you$|who you are|eligib|candidate profile|must.have|desired profile|preferred (candidate|experience|profile)/],
  ['other',/^(job |role |position |the )?(description|summary|overview|purpose|objective|opportunity|title|type|details)|^(about|company|benefits|perks|compensation|salary|ctc|pay|location|work (location|mode|schedule|days)|schedule|shift|how to apply|notice|disclaimer|equal opportunity|what we offer|why join|why |working (hours|with)|application question|inclusi|contact|department|industry|experience|reports to|position|employment|additional|interested|language|rewards|ability to|vacanc|note|age limit|important|frequently|faqs?|what happens|what to bring|selection process)\b/],
];
const kindOf = h => { const t=h.toLowerCase().replace(/^[\divxab]{1,3}[.)]\s*/,'').replace(/[:–-]+\s*$/,'').trim(); return KINDS.find(([,p])=>p.test(t))?.[0]; };
// Splits job text at headings such as "Key Responsibilities" or "Education: B.E. Civil".
export function sections(lines) {
  const out = {}; let kind = null;
  const add = l => { if (kind && kind!=='other') (out[kind] ??= []).push(l); };
  for (const line of lines) {
    const bullet = line.startsWith('- '), words = line.split(' ').length;
    if (!bullet && words<=8 && line.length<=65 && !/[.,;]$/.test(line)) { const k=kindOf(line); if (k && !/:\s*\S/.test(line)) { kind=k; continue; } }
    const inline = !bullet && line.match(/^([\p{L}][\p{L} &/'’()-]{2,45}?)\s*(?::|\s[–-]\s)\s*(\S.*)$/u), k = inline && inline[1].split(' ').length<=6 && kindOf(inline[1]);
    if (k) { kind=k; add(inline[2]); if (inline[2].length<90) kind = k==='responsibilities' || k==='knowledge' ? k : 'other'; continue; }
    add(line);
  }
  return out;
}
const DEGREE = /\b(?:B\.\s?E\b|BE\b|B\.?\s?Tech|M\.?\s?Tech|M\.\s?E\b|B\.?\s?Sc|M\.?\s?Sc|B\.?\s?Arch|MBA|ITI\b|I\.T\.I|[Dd]iploma|DIPLOMA|[Bb]achelor|[Mm]aster['’]?s|[Mm]aster (?:of|degree)|[Dd]egree in|[Gg]raduat(?:e|ion) (?:in|degree)|[Ee]ngineering [Dd]egree)/;
const educationFrom = lines => lines.flatMap(l=>l.split(/(?<=[a-z)]{3})[.;]\s+/)).find(s=>DEGREE.test(s))?.replace(/^- /,'').replace(/[,;.\s]+$/,'').slice(0,250) ?? '';
const words = x => [...new Map((Array.isArray(x) ? x : x && typeof x==='object' ? Object.values(x) : x ? [x] : []).map(v=>String(v?.label ?? v ?? '').replace(/\s+/g,' ').trim()).filter(v=>v && v!=='false').reverse().map(v=>[v.toLowerCase(),v])).values()].reverse();
const one = x => words(x).join(', ').slice(0,300);
const list = (x,n) => { const a=words(x).map(l=>l.replace(/^- /,'').slice(0,600)); return a.slice(0,n); };
export function money(min, max, unit) {
  if (!(min > 0) && !(max > 0)) return ''; const f=n=>'₹'+Number(n).toLocaleString('en-IN');
  return `Salary ${min>0 && max>0 && min!==max ? `${f(min)} to ${f(max)}` : f(max>0?max:min)}${unit ? ` per ${String(unit).toLowerCase()}` : ''}`;
}
// `d` holds what the portal states directly. The rest is read from the headings in the job text.
export function makeDetails(d) {
  const lines = toLines(d.text), s = sections(lines);
  const skills = words(d.skills).length ? words(d.skills) : (s.skills ?? []).flatMap(l=>l.length<200 ? l.replace(/^- /,'').split(/[,;|]/) : []).map(x=>x.trim()).filter(x=>x && x.length<=60);
  return {
    highlights:list(words(d.highlights).length ? d.highlights : s.highlights,8), role:one(d.role), department:one(d.department), roleCategory:one(d.roleCategory), industry:one(d.industry),
    education:one(d.education) || educationFrom(s.education ?? []) || (s.education ? list(s.education,1)[0] : educationFrom(lines)),
    skills:list(skills,25), responsibilities:list(s.responsibilities,25), knowledge:list([...(s.knowledge ?? []),...(s.skills ?? [])],25), description:lines.join('\n').slice(0,8000),
  };
}

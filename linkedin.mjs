// LinkedIn Profile Finder. Kept apart from the Job Finder: own data file, own routes, own limits.
// The Apify token is never used here. It lives in n8n's encrypted credentials; this file only calls n8n.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const LIMITS = { perRun: 20, perDay: 40, perMonth: 100, csvRows: 100 }; // Apify's free plan allows 200 profiles in total.
export const PRICE_USD = 0.004; // Apify price for one profile without email search, checked 29 Dec 2026.
const TIMEOUT_MS = 330000;      // Slightly longer than the n8n workflow's own 5 minute limit.

// Different spellings of one profile link become the same text, so duplicates can be found.
export function canonicalUrl(value) {
  let text = String(value ?? '').trim(), u;
  if (/^(www\.|[a-z]{2}\.)?linkedin\.com\//i.test(text)) text = 'https://' + text;
  try { u = new URL(text); } catch { return null; }
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.port) return null;
  if (!/^(www\.|m\.|[a-z]{2}\.)?linkedin\.com$/i.test(u.hostname)) return null;
  const m = /^\/in\/([^/]{2,450})\/?$/i.exec(u.pathname); if (!m) return null;
  let slug; try { slug = decodeURIComponent(m[1]).normalize('NFC').toLowerCase(); } catch { return null; }
  return /^[\p{L}\p{M}\p{N}._-]{2,150}$/u.test(slug) ? 'https://www.linkedin.com/in/' + encodeURIComponent(slug) : null;
}

export function parseCsv(input) {
  const text = String(input ?? '').replace(/^\uFEFF/, ''), first = text.split(/\r?\n/, 1)[0];
  const sep = [',', ';', '\t'].reduce((a, b) => first.split(b).length > first.split(a).length ? b : a);
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (quoted) throw Error('The CSV file has an unclosed quote. Save it again as CSV and retry.');
  row.push(cell); rows.push(row);
  return rows;
}

// Returns [{row, value}] where row is the line the user sees in the spreadsheet.
export function csvLinks(text) {
  const rows = parseCsv(text).map((cells, i) => ({ row: i + 1, cells })).filter(r => r.cells.some(c => c.trim()));
  if (!rows.length) throw Error('The CSV file is empty.');
  let column = rows[0].cells.findIndex(c => ['linkedin_url', 'linkedin', 'linkedin_profile', 'linkedin_profile_url', 'url', 'profile_url'].includes(c.trim().toLowerCase().replace(/[\s-]+/g, '_')));
  if (column >= 0) rows.shift(); else column = rows[0].cells.findIndex(canonicalUrl);
  if (column < 0) throw Error('The CSV file needs a column named linkedin_url.');
  if (!rows.length) throw Error('The CSV file has no profile links under the heading.');
  if (rows.length > LIMITS.csvRows) throw Error(`The CSV file has ${rows.length} rows. The limit is ${LIMITS.csvRows}.`);
  return rows.map(r => ({ row: r.row, value: (r.cells[column] ?? '').trim() }));
}

const pad = n => String(n).padStart(2, '0');
const dayKey = d => { d = new Date(d); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export function usage(runs, now = new Date()) {
  const today = dayKey(now), sum = list => list.reduce((n, r) => n + (r.counted || 0), 0);
  return { today: sum(runs.filter(r => dayKey(r.startedAt) === today)), month: sum(runs.filter(r => dayKey(r.startedAt).slice(0, 7) === today.slice(0, 7))) };
}

const span = x => [x.start, x.end].filter(Boolean).join(' – ');
const FIELDS = [
  ['linkedin_url', p => p.url], ['status', p => p.status], ['full_name', p => p.fullName], ['headline', p => p.headline],
  ['current_company', p => p.company], ['location', p => p.location],
  ['experience', p => p.experience.map(e => [e.position, e.company].filter(Boolean).join(' at ') + (span(e) ? ` (${span(e)})` : '')).join('\n')],
  ['education', p => p.education.map(e => [e.degree, e.field, e.school].filter(Boolean).join(', ')).join('\n')],
  ['skills', p => p.skills.join(', ')], ['fetched_at', p => p.fetchedAt], ['consent_confirmed_at', p => p.consentAt],
];
// A leading = + - or @ would run as a formula in Excel, so it is quoted.
const csvCell = v => '"' + String(v ?? '').replace(/^(?=\s*[=+@-])/, "'").replaceAll('"', '""') + '"';
export const toCsv = profiles => '\uFEFF' + [FIELDS.map(f => f[0]).join(','), ...profiles.map(p => FIELDS.map(f => csvCell(f[1](p))).join(','))].join('\r\n');

const text = (v, max = 500) => typeof v === 'string' ? v.slice(0, max) : '';
const items = (v, keys) => (Array.isArray(v) ? v : []).slice(0, 100).map(x => Object.fromEntries(keys.map(k => [k, text(x?.[k])])));
const emptyProfile = { fullName: '', headline: '', company: '', location: '', experience: [], education: [], skills: [] };

// Calls n8n once and never retries, because a retry could be charged twice.
// Errors carry charged:false only when it is certain that Apify did no work.
function callN8n(url, secret, payload, timeoutMs) {
  const fail = (message, charged) => Object.assign(Error(message), { charged });
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(payload));
    const req = http.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'X-TEC-Secret': secret } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('error', () => reject(fail('The connection to n8n was lost.', true)));
      res.on('end', () => {
        if ([401, 403].includes(res.statusCode)) return reject(fail('n8n refused the dashboard. Run setup-linkedin.cmd again and wait a minute. If this stays, restart n8n.', false));
        if (res.statusCode === 404) return reject(fail('The LinkedIn workflow is not published in n8n. Run setup-linkedin.cmd and wait a minute. If this stays, restart n8n.', false));
        let out; try { out = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* handled below */ }
        if (res.statusCode === 200 && out?.ok === true && Array.isArray(out.profiles)) return resolve(out.profiles);
        reject(fail(text(out?.ok === false ? out.message : '') || 'n8n stopped before returning a result.', out?.charged !== false));
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(Error('timeout'), { code: 'TEC_TIMEOUT' })));
    req.on('error', e => reject(e.code === 'ECONNREFUSED' ? fail('n8n is not running. Double-click start-n8n.cmd, wait a minute and try again.', false)
      : fail(e.code === 'TEC_TIMEOUT' ? 'No answer from n8n in time.' : 'The connection to n8n was lost.', true)));
    req.end(data);
  });
}

export async function createLinkedin({ root, dataDir, port, timeoutMs = TIMEOUT_MS }) {
  const file = path.join(dataDir, 'linkedin.json');
  let data = { profiles: [], runs: [] }, saving = Promise.resolve(), busy = false;
  try { data = { ...data, ...JSON.parse(await fs.readFile(file, 'utf8')) }; } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const save = () => { const snapshot = JSON.stringify(data, null, 2); saving = saving.catch(() => {}).then(async () => { await fs.writeFile(file + '.tmp', snapshot); await fs.rename(file + '.tmp', file); }); return saving; };
  const setting = async name => { if (process.env[name]) return process.env[name]; try { return (await fs.readFile(path.join(root, '.env'), 'utf8')).match(new RegExp(`^\\s*(?:\\uFEFF)?${name}\\s*=\\s*["']?([^\\s"']+)`, 'm'))?.[1] || ''; } catch { return ''; } };
  const store = (run, list) => { const urls = new Set(list.map(p => p.url)); data.profiles = [...list.map(p => ({ ...emptyProfile, ...p, consentAt: run.startedAt, runId: run.id })), ...data.profiles.filter(p => !urls.has(p.url))]; };
  // The result is unknown, so the links stay blocked: asking again might be charged twice.
  const unconfirmed = (run, message) => {
    store(run, run.pending.map(url => ({ url, status: 'unconfirmed', fetchedAt: new Date().toISOString() })));
    Object.assign(run, { status: 'unconfirmed', message: `${message} Apify may still have charged for this. Check your Apify runs first. To try a link again, delete its row.` });
  };
  const interrupted = data.runs.filter(r => r.status === 'running');
  for (const run of interrupted) { unconfirmed(run, 'The dashboard closed during this lookup.'); run.finishedAt = new Date().toISOString(); delete run.pending; }
  if (interrupted.length) await save();

  function plan(b) {
    const bulk = typeof b.csv === 'string';
    const links = bulk ? csvLinks(b.csv) : [{ row: 1, value: String(b.url ?? '').trim() }];
    const fresh = [], invalid = [], seen = new Set(), known = new Map(data.profiles.map(p => [p.url, p])); let duplicates = 0, saved = 0;
    for (const { row, value } of links) {
      const url = canonicalUrl(value);
      if (!url) invalid.push({ row, value: value.slice(0, 120) });
      else if (seen.has(url)) duplicates++;
      else { seen.add(url); if (known.has(url)) saved++; else fresh.push(url); }
    }
    if (!bulk && invalid.length) throw Error('Enter a LinkedIn profile link like https://www.linkedin.com/in/your-name');
    const used = usage(data.runs), n = fresh.length;
    const blocked = invalid.length ? `Fix the links in row ${invalid.map(i => i.row).join(', ')} of the CSV first. Nothing was sent.`
      : n > LIMITS.perRun ? `${n} new profiles is over the limit of ${LIMITS.perRun} in one go. Split the file.`
      : used.today + n > LIMITS.perDay ? `Daily limit: ${Math.max(0, LIMITS.perDay - used.today)} of ${LIMITS.perDay} profiles left today, and this needs ${n}.`
      : used.month + n > LIMITS.perMonth ? `Monthly limit: ${Math.max(0, LIMITS.perMonth - used.month)} of ${LIMITS.perMonth} profiles left this month, and this needs ${n}.` : '';
    return { source: bulk ? 'CSV upload' : 'Single link', rows: links.length, urls: fresh, duplicates, saved, invalid, blocked, estimatedUsd: Number((n * PRICE_USD).toFixed(3)) };
  }

  async function execute(run, url, secret) {
    const urls = run.pending;
    try {
      const wanted = new Set(urls), found = new Map();
      for (const p of await callN8n(url, secret, { urls, consent: 'Yes' }, timeoutMs)) if (wanted.has(p?.url) && p.found === true) found.set(p.url, p);
      const fetchedAt = new Date().toISOString();
      store(run, urls.map(u => { const p = found.get(u); return p ? { url: u, status: 'fetched', fetchedAt, fullName: text(p.fullName), headline: text(p.headline), company: text(p.company), location: text(p.location),
        experience: items(p.experience, ['position', 'company', 'start', 'end']), education: items(p.education, ['school', 'degree', 'field']), skills: (Array.isArray(p.skills) ? p.skills : []).map(s => text(s, 100)).filter(Boolean).slice(0, 100) } : { url: u, status: 'not_found', fetchedAt }; }));
      Object.assign(run, { fetched: found.size, notFound: urls.length - found.size, status: found.size === urls.length ? 'success' : found.size ? 'partial' : 'not found' });
    } catch (e) {
      if (e.charged === false) Object.assign(run, { status: 'failed', counted: 0, message: `${e.message} Nothing was charged.` });
      else unconfirmed(run, e.message);
    } finally { run.finishedAt = new Date().toISOString(); delete run.pending; busy = false; await save(); }
  }

  async function start(b) {
    if (b.consent !== true) throw Error('Confirm that every profile owner has agreed to this lookup.');
    if (b.costApproved !== true) throw Error('Approve the cost before starting.');
    if (busy) throw Object.assign(Error('A lookup is already running. Wait for it to finish.'), { status: 409 });
    busy = true;
    try {
      const p = plan(b); if (p.blocked) throw Error(p.blocked);
      if (!p.urls.length) throw Error('These profiles are already saved, so nothing was sent and nothing was charged.');
      const secret = await setting('TEC_N8N_SECRET'); if (!secret) throw Error('Setup is not finished. Double-click setup-linkedin.cmd first.');
      const url = await setting('TEC_N8N_LINKEDIN_URL') || 'http://127.0.0.1:5678/webhook/tec-linkedin-profiles';
      // Counted and written to disk before the call, so a crash cannot hide spending.
      const run = { id: randomUUID(), startedAt: new Date().toISOString(), source: p.source, rows: p.rows, duplicates: p.duplicates, saved: p.saved, sent: p.urls.length, counted: p.urls.length, fetched: 0, notFound: 0, estimatedUsd: p.estimatedUsd, consent: true, costApproved: true, status: 'running', pending: p.urls };
      data.runs.unshift(run);
      try { await save(); } catch (e) { data.runs.shift(); throw e; }
      execute(run, url, secret).catch(e => console.error('LinkedIn save failed:', e.message));
      return { id: run.id };
    } catch (e) { busy = false; throw e; }
  }

  return async function handle(req, res, u, { json, body }) {
    // Refuses other websites that point their own name at this computer.
    if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host)) return json(res, 403, { error: 'Host not permitted' });
    const at = `${req.method} ${u.pathname}`;
    try {
      if (at === 'GET /api/linkedin/state') return json(res, 200, { profiles: data.profiles, runs: data.runs.slice(0, 200).map(({ pending, ...r }) => r), busy, ready: !!await setting('TEC_N8N_SECRET'), usage: usage(data.runs), limits: LIMITS, priceUsd: PRICE_USD });
      if (at === 'POST /api/linkedin/check') return json(res, 200, plan(await body(req)));
      if (at === 'POST /api/linkedin/run') return json(res, 202, await start(await body(req)));
      if (at === 'POST /api/linkedin/delete') {
        const { url } = await body(req), before = data.profiles.length;
        data.profiles = data.profiles.filter(p => p.url !== url); if (data.profiles.length === before) return json(res, 404, { error: 'Profile not found' });
        await save(); return json(res, 200, { ok: true });
      }
      if (at === 'GET /api/linkedin/export.csv') { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="tec-linkedin-profiles.csv"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); return res.end(toCsv(data.profiles)); }
      return json(res, 404, { error: 'Not found' });
    } catch (e) { return json(res, e.status || 400, { error: e.message }); }
  };
}

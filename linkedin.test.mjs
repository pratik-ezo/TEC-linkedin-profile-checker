import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { canonicalUrl, csvLinks, toCsv, usage, createLinkedin, LIMITS } from './linkedin.mjs';

const U = s => `https://www.linkedin.com/in/${s}`;
test('spellings of one profile become one link, and other sites are refused', () => {
  for (const v of ['https://in.linkedin.com/in/Demo-One/?trk=x', 'linkedin.com/in/demo-one', 'http://www.linkedin.com/in/demo-one#a']) assert.equal(canonicalUrl(v), U('demo-one'));
  for (const v of ['', 'demo', 'https://linkedin.com.evil.example/in/demo', 'https://www.linkedin.com/company/demo', 'https://user@www.linkedin.com/in/demo', 'https://www.linkedin.com/in/a%2Fb', 'javascript:alert(1)']) assert.equal(canonicalUrl(v), null, v);
});
test('CSV files from Excel are read, with row numbers kept', () => {
  assert.deepEqual(csvLinks('\uFEFFName;LinkedIn URL\r\n"A; B";x\r\n\r\nC;y\r\n'), [{ row: 2, value: 'x' }, { row: 4, value: 'y' }]);
  assert.equal(csvLinks(U('no-heading'))[0].row, 1);
  assert.throws(() => csvLinks('name\nx'), /linkedin_url/);
  assert.throws(() => csvLinks('linkedin_url\n' + 'x\n'.repeat(LIMITS.csvRows + 1)), /limit/);
});
test('CSV export stops formulas', () => {
  const out = toCsv([{ url: U('a'), status: 'fetched', fullName: '=1+1', headline: ' @x', company: 'A "B"', location: '', experience: [{ position: '-P', company: 'C', start: '', end: '' }], education: [], skills: [] }]);
  assert.match(out, /"'=1\+1","' @x","A ""B""/); assert.match(out, /"'-P at C"/);
});
test('usage counts today and this month only', () => {
  const now = new Date(2026, 11, 29, 12);
  assert.deepEqual(usage([{ startedAt: new Date(2026, 11, 29, 1), counted: 3 }, { startedAt: new Date(2026, 11, 2), counted: 4 }, { startedAt: new Date(2026, 10, 29), counted: 9 }], now), { today: 3, month: 7 });
});

async function setup(t, answer, { timeoutMs = 2000, seed, host } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tec-li-')), calls = [], file = path.join(dir, 'linkedin.json'); if (seed) fs.writeFileSync(file, JSON.stringify(seed));
  const n8n = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; calls.push({ body: JSON.parse(b), secret: req.headers['x-tec-secret'] }); const [status, value] = await answer(calls.at(-1).body) ?? []; if (!status) return; res.writeHead(status); res.end(JSON.stringify(value)); });
  await new Promise(r => n8n.listen(0, '127.0.0.1', r));
  fs.writeFileSync(path.join(dir, '.env'), `TEC_N8N_SECRET=s3cret\nTEC_N8N_LINKEDIN_URL=http://127.0.0.1:${n8n.address().port}/webhook/x\n`);
  t.after(() => { n8n.closeAllConnections(); n8n.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const handle = await createLinkedin({ root: dir, dataDir: dir, port: 3030, timeoutMs });
  const call = async (method, p, payload) => { let status, value; await handle({ method, headers: { host: host || '127.0.0.1:3030' } }, { writeHead() {}, end() {} }, new URL('http://x/api/linkedin/' + p), { json: (_, s, v) => { status = s; value = v; }, body: async () => payload }); return { status, ...value }; };
  const run = async payload => { const r = await call('POST', 'run', { consent: true, costApproved: true, ...payload }); if (r.status !== 202) return r; for (;;) { const s = await call('GET', 'state'); if (!s.busy) return s; await new Promise(f => setTimeout(f, 10)); } };
  return { call, run, calls, n8n, file };
}
const good = b => [200, { ok: true, profiles: b.urls.map(url => ({ url, found: !url.endsWith('missing'), fullName: 'Fixture Person', email: 'private@example.test', skills: ['AutoCAD'] })) }];

test('needs consent and cost approval, then never asks for a saved profile again', async t => {
  const x = await setup(t, good);
  assert.match((await x.run({ url: U('demo'), consent: false })).error, /agreed/); assert.match((await x.run({ url: U('demo'), consent: 'true' })).error, /agreed/); assert.match((await x.run({ url: U('demo'), costApproved: false })).error, /cost/); assert.equal(x.calls.length, 0);
  const s = await x.run({ url: U('demo') }); assert.equal(s.profiles[0].fullName, 'Fixture Person'); assert.equal(s.profiles[0].email, undefined); assert.ok(s.profiles[0].consentAt); assert.equal(s.runs[0].status, 'success'); assert.equal(s.usage.today, 1);
  assert.deepEqual(x.calls[0], { body: { urls: [U('demo')], consent: 'Yes' }, secret: 's3cret' });
  assert.match((await x.run({ url: 'linkedin.com/in/DEMO/' })).error, /already saved/); assert.equal(x.calls.length, 1);
  assert.equal(JSON.stringify(s).includes('s3cret'), false);
});
test('bulk file: repeats and saved links are skipped, a bad row stops everything', async t => {
  const x = await setup(t, good); await x.run({ url: U('one') });
  const bad = await x.run({ csv: `linkedin_url\n${U('two')}\nhello` }); assert.match(bad.error, /row 3/); assert.equal(x.calls.length, 1);
  const s = await x.run({ csv: `linkedin_url\n${U('one')}\n${U('two')}\n${U('two')}/\n${U('missing')}` });
  assert.deepEqual(x.calls[1].body.urls, [U('two'), U('missing')]); assert.equal(s.runs[0].status, 'partial'); assert.equal(s.runs[0].duplicates, 1); assert.equal(s.runs[0].saved, 1); assert.equal(s.profiles.length, 3);
});
test('two requests at once: only one is sent', async t => {
  const x = await setup(t, async b => { await new Promise(r => setTimeout(r, 60)); return good(b); });
  const both = await Promise.all([x.run({ url: U('demo') }), x.run({ url: U('demo') })]); assert.equal(x.calls.length, 1); assert.equal(both.filter(r => r.status === 409).length, 1);
});
test('limits per run, day and month', async t => {
  const many = n => 'linkedin_url\n' + Array.from({ length: n }, (_, i) => U('p' + i)).join('\n'), old = (d, counted) => ({ id: 'a', startedAt: d.toISOString(), status: 'success', counted });
  const a = await setup(t, good); assert.match((await a.run({ csv: many(21) })).error, /limit of 20/);
  const b = await setup(t, good, { seed: { profiles: [], runs: [old(new Date(), LIMITS.perDay - 1)] } }); assert.match((await b.run({ csv: many(2) })).error, /Daily/);
  const now = new Date(), other = new Date(now.getFullYear(), now.getMonth(), now.getDate() === 1 ? 2 : 1, 12);
  const c = await setup(t, good, { seed: { profiles: [], runs: [old(other, LIMITS.perMonth - 1)] } }); assert.match((await c.run({ csv: many(2) })).error, /Monthly/);
  assert.equal(a.calls.length + b.calls.length + c.calls.length, 0);
});
test('failures that cost nothing give the allowance back and can be tried again', async t => {
  let answer = [403, {}]; const x = await setup(t, () => answer);
  for (const [a, m] of [[[403, {}], /refused/], [[404, {}], /not published/], [[200, { ok: false, message: 'No credit.', charged: false }], /No credit/]]) { answer = a; const s = await x.run({ url: U('demo') }); assert.match(s.runs[0].message, m); assert.equal(s.usage.today, 0); assert.equal(s.profiles.length, 0); }
  x.n8n.closeAllConnections(); await new Promise(r => x.n8n.close(r)); assert.match((await x.run({ url: U('demo') })).runs[0].message, /not running/);
});
test('unknown results stay counted and blocked until the row is deleted', async t => {
  const x = await setup(t, () => undefined, { timeoutMs: 80 }); const s = await x.run({ url: U('demo') });
  assert.equal(s.runs[0].status, 'unconfirmed'); assert.equal(s.usage.today, 1); assert.match((await x.run({ url: U('demo') })).error, /already saved/); assert.equal(x.calls.length, 1);
  await x.call('POST', 'delete', { url: U('demo') }); await x.run({ url: U('demo') }); assert.equal(x.calls.length, 2);
  const y = await setup(t, () => [500, { message: 'Error in workflow' }]); assert.equal((await y.run({ url: U('demo') })).usage.today, 1);
});
test('a lookup cut off by closing the dashboard is kept as unconfirmed', async t => {
  const x = await setup(t, good, { seed: { profiles: [], runs: [{ id: 'a', startedAt: new Date().toISOString(), status: 'running', counted: 1, pending: [U('demo')] }] } });
  const s = await x.call('GET', 'state'); assert.equal(s.profiles[0].status, 'unconfirmed'); assert.equal(s.runs[0].status, 'unconfirmed'); assert.equal(s.usage.today, 1);
});
test('other websites cannot read the data', async t => { const x = await setup(t, good, { host: 'evil.example' }); assert.equal((await x.call('GET', 'state')).status, 403); });

const wf = JSON.parse(fs.readFileSync(new URL('./workflows/linkedin-profile-finder.json', import.meta.url))), node = n => wf.nodes.find(x => x.name === n);
const code = (n, json, queries) => vm.runInNewContext(`(()=>{${node(n).parameters.jsCode}\n})()`, { $input: { first: () => ({ json }) }, $: () => ({ first: () => ({ json: { queries } }) }) })[0].json;
test('workflow: checks again, caps spending and keeps no secrets', () => {
  const v = body => code('Validate and deduplicate', { body });
  assert.throws(() => v({ urls: [U('a1')], consent: 'No' })); assert.throws(() => v({ urls: ['https://evil.example/in/a1'], consent: 'Yes' })); assert.throws(() => v({ urls: Array.from({ length: 21 }, (_, i) => U('p' + i)), consent: 'Yes' }));
  assert.equal(v({ urls: [U('a1'), U('a1')], consent: 'Yes' }).maxUsd, 0.005);
  assert.equal(node('Request from dashboard').parameters.authentication, 'headerAuth'); assert.equal(wf.active, false); assert.doesNotMatch(JSON.stringify(wf), /apify_api_|Bearer/);
});
test('workflow: results go only to the right person and private fields are dropped', () => {
  const m = (statusCode, body, q = [U('demo'), U('missing')]) => code('Keep authorized professional fields', { statusCode, body }, q);
  const out = m(201, [{ linkedinUrl: 'https://www.linkedin.com/in/Demo/', firstName: 'F', lastName: 'O', email: 'private', topSkills: 'A • B' }, { linkedinUrl: U('other'), firstName: 'X' }]);
  assert.equal(out.profiles[0].fullName, 'F O'); assert.equal(out.profiles[0].skills.join(), 'A,B'); assert.equal(out.profiles[1].found, false); assert.equal(JSON.stringify(out).includes('private'), false);
  assert.equal(m(401, { error: {} }).charged, false); assert.equal(m(402, {}).charged, false); assert.equal(m(400, { error: { type: 'run-failed' } }).charged, true); assert.equal(m(undefined, undefined).charged, true);
});

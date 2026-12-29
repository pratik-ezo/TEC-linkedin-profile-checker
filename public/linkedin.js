// LinkedIn Profile Finder screen. Uses $, esc, api and notify from app.js.
(() => {
  let li = { profiles: [], runs: [] }, waiting = null, timer = null; const opened = new Set();
  const LABEL = { fetched: 'Fetched', not_found: 'Not found', unconfirmed: 'Not confirmed' };
  const money = n => '$' + Number(n).toFixed(3), when = v => v ? new Date(v).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '–';
  const list = (rows, make) => rows.length ? `<ul>${rows.map(r => `<li>${esc(make(r))}</li>`).join('')}</ul>` : '<span class="none">Not provided</span>';
  const details = p => `<tr class="detail-row"><td colspan="6"><dl><div class="wide"><dt>Experience</dt><dd>${list(p.experience, e => [e.position, e.company].filter(Boolean).join(' at ') + ([e.start, e.end].some(Boolean) ? ` (${[e.start, e.end].filter(Boolean).join(' – ')})` : ''))}</dd></div><div class="wide"><dt>Education</dt><dd>${list(p.education, e => [e.degree, e.field, e.school].filter(Boolean).join(', '))}</dd></div><div class="wide"><dt>Skills</dt><dd>${p.skills.length ? p.skills.map(s => `<span class="chip">${esc(s)}</span>`).join('') : '<span class="none">Not provided</span>'}</dd></div><div><dt>Consent confirmed</dt><dd>${esc(when(p.consentAt))}</dd></div></dl></td></tr>`;
  function draw() {
    const { usage: u, limits: l } = li;
    $('liUsage').innerHTML = [['Saved profiles', li.profiles.length], ['Used today', `${u.today} / ${l.perDay}`], ['Used this month', `${u.month} / ${l.perMonth}`], ['Cost per profile', money(li.priceUsd)]].map(([a, b]) => `<div class="stat"><span>${a}</span><strong>${b}</strong></div>`).join('');
    $('liSetup').classList.toggle('hidden', li.ready);
    $('liLimits').textContent = `Up to ${l.perRun} new profiles at a time, ${l.perDay} a day and ${l.perMonth} a month. Profiles already in the table are never requested or charged again.`;
    const q = $('liSearch').value.toLowerCase(), rows = li.profiles.filter(p => `${p.fullName} ${p.headline} ${p.company} ${p.location} ${p.url} ${p.skills.join(' ')}`.toLowerCase().includes(q));
    $('liRows').innerHTML = rows.map(p => { const name = p.fullName || decodeURIComponent(p.url.split('/in/')[1]); return `<tr><td><strong>${esc(name)}</strong><small>${esc(p.headline)}</small><small><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">Open profile ↗</a>${p.status === 'fetched' ? `<button class="copy-btn" data-li-open="${esc(p.url)}" aria-expanded="${opened.has(p.url)}">${opened.has(p.url) ? 'Hide details' : 'View details'}</button>` : ''}</small></td><td>${esc(p.company) || '–'}</td><td>${esc(p.location) || '–'}</td><td><span class="badge ${p.status === 'fetched' ? 'approved' : p.status === 'not_found' ? 'rejected' : ''}">${esc(LABEL[p.status] || p.status)}</span></td><td>${esc(when(p.fetchedAt))}</td><td><button class="small-btn" data-li-delete="${esc(p.url)}" data-name="${esc(name)}">Delete</button></td></tr>${opened.has(p.url) ? details(p) : ''}`; }).join('');
    $('liEmpty').classList.toggle('hidden', !!rows.length);
    $('liRuns').innerHTML = li.runs.map(r => `<div class="list-row"><div><strong>${esc(when(r.startedAt))} · ${esc(r.source)} · ${esc(r.status)}</strong><p>${r.sent} sent · ${r.fetched} fetched · ${r.notFound} not found · ${r.duplicates} repeated in the file · ${r.saved} already saved · ${r.counted ? `about ${money(r.estimatedUsd)}` : 'no charge'}</p><p>Consent and cost confirmed ${esc(when(r.startedAt))}</p>${r.message ? `<p>${esc(r.message)}</p>` : ''}</div></div>`).join('') || '<p class="muted padded">No lookups yet.</p>';
    document.querySelectorAll('#linkedin [data-li-submit]').forEach(b => { b.disabled = li.busy; });
  }
  async function load() { li = await api('/api/linkedin/state'); draw(); clearTimeout(timer); if (li.busy) timer = setTimeout(poll, 2000); }
  async function poll() {
    try { await load(); if (!li.busy) { const r = li.runs[0]; notify(r.message || `Lookup finished: ${r.fetched} fetched, ${r.notFound} not found.`, r.status !== 'success'); } }
    catch { notify('Lost contact with the dashboard. Check that its black window is still open.', true); timer = setTimeout(poll, 5000); }
  }
  async function check(input) {
    try {
      const p = await api('/api/linkedin/check', input); waiting = input;
      const line = [`${p.urls.length} new`, `${p.duplicates} repeated`, `${p.saved} already saved`, p.invalid.length ? `${p.invalid.length} not valid` : ''].filter(Boolean).join(' · ');
      $('liPlan').innerHTML = `<p><strong>${esc(line)}</strong></p>${p.invalid.map(i => `<p>Row ${i.row}: ${esc(i.value || '(empty)')}</p>`).join('')}<p>${esc(p.blocked || (p.urls.length ? `This will cost about ${money(p.estimatedUsd)} of Apify credit.` : 'Nothing new to fetch, so there is no charge.'))}</p>`;
      const go = !p.blocked && p.urls.length > 0; $('liConsentRow').classList.toggle('hidden', !go); $('liGo').classList.toggle('hidden', !go);
      $('liConsent').checked = false; $('liGo').textContent = `Approve ${money(p.estimatedUsd)} and fetch`; $('liDialog').showModal();
    } catch (e) { notify(e.message, true); }
  }
  $('liSingle').onsubmit = e => { e.preventDefault(); check({ url: $('liUrl').value }); };
  $('liBulk').onsubmit = async e => {
    e.preventDefault(); const f = $('liFile').files[0]; if (!f) return;
    if (!/\.csv$/i.test(f.name)) return notify('Choose a .csv file. In Excel use File > Save As > CSV.', true);
    if (f.size > 300000) return notify('This file is too large for a list of 100 links.', true);
    check({ csv: await f.text() });
  };
  $('liCancel').onclick = $('liClose').onclick = () => $('liDialog').close();
  $('liConfirm').onsubmit = async e => {
    e.preventDefault(); $('liGo').disabled = true;
    try { await api('/api/linkedin/run', { ...waiting, consent: $('liConsent').checked, costApproved: true }); $('liDialog').close(); $('liSingle').reset(); $('liBulk').reset(); notify('Fetching profiles. This can take a few minutes. You can leave this page open.'); await load(); }
    catch (err) { $('liDialog').close(); notify(err.message, true); } finally { $('liGo').disabled = false; }
  };
  $('liSearch').oninput = draw;
  $('liRows').onclick = async e => {
    const o = e.target.closest('[data-li-open]'), d = e.target.closest('[data-li-delete]');
    if (o) { const id = o.dataset.liOpen; if (!opened.delete(id)) opened.add(id); draw(); }
    if (d && confirm(`Delete ${d.dataset.name}? Fetching this profile again later will be charged again.`)) try { await api('/api/linkedin/delete', { url: d.dataset.liDelete }); await load(); notify('Profile deleted.'); } catch (err) { notify(err.message, true); }
  };
  document.querySelector('nav [data-view=linkedin]').addEventListener('click', () => load().catch(e => notify(e.message, true)));
})();

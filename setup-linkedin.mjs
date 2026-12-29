// Puts the LinkedIn workflow and its two secrets into n8n on this computer. Safe to run again, for example after changing the Apify token.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url)), envFile = path.join(root, '.env');
const stop = message => { console.error('\nSTOPPED: ' + message); process.exit(1); };
let env = ''; try { env = fs.readFileSync(envFile, 'utf8'); } catch { stop('There is no .env file. Copy .env.example to .env and paste your Apify token in it.'); }
const read = name => env.match(new RegExp(`^\\s*(?:\\uFEFF)?${name}\\s*=\\s*["']?([^\\s"']+)`, 'm'))?.[1] || '';
const token = read('APIFY_TOKEN'); if (!token) stop('APIFY_TOKEN is empty in the .env file.');
let secret = read('TEC_N8N_SECRET');
if (!secret) { // Only the dashboard and n8n know this. It stops anything else from starting paid lookups.
  secret = randomBytes(32).toString('hex');
  fs.appendFileSync(envFile, `${env.endsWith('\n') || !env ? '' : '\n'}# Made by setup-linkedin. Lets the dashboard use the LinkedIn workflow in n8n.\nTEC_N8N_SECRET=${secret}\n`);
}
const n8n = (...args) => {
  const r = spawnSync(['n8n', ...args].map(a => /\s/.test(a) ? `"${a}"` : a).join(' '), { shell: true, encoding: 'utf8' });
  if (r.status !== 0) throw Error(`n8n ${args[0]} did not work.\n${r.stdout || ''}${r.stderr || ''}`.replaceAll(token, '***').replaceAll(secret, '***'));
};
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tec-n8n-')); let failed = '';
try {
  const file = path.join(temp, 'credentials.json');
  fs.writeFileSync(file, JSON.stringify([
    { id: 'tecApifyToken001', name: 'TEC - Apify token', type: 'httpHeaderAuth', data: { name: 'Authorization', value: `Bearer ${token}`, allowedHttpRequestDomains: 'domains', allowedDomains: 'api.apify.com' } },
    { id: 'tecDashSecret001', name: 'TEC - Dashboard secret', type: 'httpHeaderAuth', data: { name: 'X-TEC-Secret', value: secret, allowedHttpRequestDomains: 'none' } },
  ]), { mode: 0o600 });
  console.log('1/3 Saving the secrets in n8n (encrypted)...'); n8n('import:credentials', `--input=${file}`); fs.rmSync(file);
  console.log('2/3 Importing the LinkedIn workflow...'); n8n('import:workflow', `--input=${path.join(root, 'workflows', 'linkedin-profile-finder.json')}`);
  console.log('3/3 Publishing it...'); n8n('publish:workflow', '--id=tecLinkedInFind1');
} catch (e) { failed = e.message; } finally { fs.rmSync(temp, { recursive: true, force: true }); }
if (failed) stop(failed);
console.log('\nDone. No profile was looked up and nothing was charged.\nn8n picks this up within about a minute. If the dashboard says the workflow is not published, restart n8n.');

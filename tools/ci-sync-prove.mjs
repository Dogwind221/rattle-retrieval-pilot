#!/usr/bin/env node
/**
 * Sync changed tracked files to the proof repo through the GitHub
 * Contents API (the local network blocks git smart-HTTP), dispatch the proof
 * workflow, wait for it, and save its proof.log under evidence/runs/.
 *
 * Not needed to reproduce the result: .github/workflows/prove.yml is the
 * canonical proof recipe. This is the convenience driver used from Windows.
 *
 * needs: GH_TOKEN in the environment, gh CLI.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const REPO = process.env.PROOF_REPO || 'Dogwind221/rattle-retrieval-pilot';
const BRANCH = 'main';
const token = process.env.GH_TOKEN;
if (!token) { console.error('GH_TOKEN is required'); process.exit(2); }
const API = 'https://api.github.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, suffix, body, retries = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(API + suffix, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'dsh-agent',
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      if (!r.ok) {
        if (r.status >= 500 && attempt < retries) { await sleep(1000 * attempt); continue; }
        throw new Error(`${method} ${suffix} -> ${r.status} ${text.slice(0, 400)}`);
      }
      return text ? JSON.parse(text) : {};
    } catch (e) {
      const transient = String(e.message).includes('fetch failed') || / -> 5\d\d /.test(String(e.message));
      if (transient && attempt < retries) { await sleep(1500 * attempt); continue; }
      throw e;
    }
  }
}
const gh = (args) => execFileSync('gh', args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GH_TOKEN: token } }).trim();
const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
const blobSha = (buf) => crypto.createHash('sha1').update('blob ' + buf.length + '\0').update(buf).digest('hex');

/* 1. upload changed tracked files, one Contents API commit each (small project). */
const files = git(['ls-files', '-z']).split('\0').filter(Boolean);
const tree = await api('GET', `/repos/${REPO}/git/trees/${BRANCH}?recursive=1`);
const remote = new Map((tree.tree || []).filter((x) => x.type === 'blob').map((x) => [x.path, x.sha]));
const changed = [];
for (const f of files) {
  const buf = fs.readFileSync(path.join(ROOT, f));
  const sha = blobSha(buf);
  if (remote.get(f) === sha) continue;
  changed.push(f);
  const body = { message: `Update ${f}`, content: buf.toString('base64'), branch: BRANCH };
  if (remote.has(f)) body.sha = remote.get(f);
  await api('PUT', `/repos/${REPO}/contents/${f.split('/').map(encodeURIComponent).join('/')}`, body);
  console.log('uploaded', f);
}
console.log(`changed ${changed.length} file(s)`);

/* 2. dispatch and wait for the new run. */
const before = JSON.parse(gh(['run', 'list', '-R', REPO, '--limit', '1', '--json', 'databaseId']))[0]?.databaseId || 0;
const dispatchOut = execFileSync('gh', ['workflow', 'run', 'prove.yml', '-R', REPO, '--ref', BRANCH], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, GH_TOKEN: token },
});
console.error(dispatchOut.trim());
let runId = 0;
for (let i = 0; i < 30 && !runId; i++) {
  await sleep(2000);
  const list = JSON.parse(gh(['run', 'list', '-R', REPO, '--limit', '5', '--json', 'databaseId,event,headSha,status']));
  const hit = list.find((r) => r.databaseId > before);
  if (hit) runId = hit.databaseId;
}
if (!runId) throw new Error('no new workflow run appeared');
console.log('run', runId);
let run;
for (let i = 0; i < 96; i++) {
  run = JSON.parse(gh(['run', 'view', String(runId), '-R', REPO, '--json', 'status,conclusion,url,headSha,displayTitle,createdAt,updatedAt']));
  console.log(new Date().toISOString().slice(11, 19), run.status, run.conclusion || '');
  if (run.status === 'completed') break;
  await sleep(5000);
}

/* 3. collect the artifact (upload step uses if: always). */
const outDir = path.join(ROOT, 'evidence', 'runs', String(runId));
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
let artifactNote = '';
try {
  execFileSync('gh', ['run', 'download', String(runId), '-R', REPO, '-n', 'rattle-proof-log', '-D', outDir], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, GH_TOKEN: token },
  });
  fs.copyFileSync(path.join(outDir, 'proof.log'), path.join(ROOT, 'evidence', 'rattle-proof-latest.log'));
} catch (e) {
  artifactNote = String(e.message);
  console.error('artifact download failed:', artifactNote);
}
fs.writeFileSync(path.join(outDir, 'run.json'), JSON.stringify({ ...run, runId, changedFiles: changed, artifactNote }, null, 2) + '\n');
const proofPath = path.join(outDir, 'proof.log');
if (fs.existsSync(proofPath)) {
  const proof = fs.readFileSync(proofPath, 'utf8');
  console.log(proof.slice(-9000));
}
console.log('conclusion', run.conclusion || 'none');
process.exit(run.conclusion === 'success' ? 0 : 1);

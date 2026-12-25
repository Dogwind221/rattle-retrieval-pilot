#!/usr/bin/env node
/**
 * Run the pinned reference implementation (embed.mjs + retrieve.mjs) over the
 * frozen 552-chunk fixture and write the golden outputs + published metrics.
 *
 * Golden values are exactly what createRetriever(chunks).search* returns; the
 * only derived value is the 1e-6 integer scaling used to compare with the
 * Rattle CLI without depending on decimal float formatting.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback;
};
const workbenchDir = arg('workbench', path.join(ROOT, 'reference', 'Dw-LiveWorkbench'));
const privateDir = arg('private', path.join(ROOT, 'fixtures', 'private'));
const outPath = arg('out', path.join(privateDir, 'golden.json'));
const metricsPath = arg('metrics', path.join(privateDir, 'metrics.json'));

const chunks = JSON.parse(fs.readFileSync(path.join(privateDir, 'chunks-552.json'), 'utf8'));
const questionDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'questions-56.json'), 'utf8'));
const cases = questionDoc.cases;
const { createRetriever } = await import(pathToFileURL(path.join(workbenchDir, 'server/lib/rag/retrieve.mjs')).href);
const retriever = createRetriever(chunks);
const ks = [8, 50];

const e6 = (x) => Math.round(x * 1e6);
const rankFromReasons = (hit) => {
  let rb = 0;
  let rv = 0;
  let named = false;
  for (const reason of hit.reasons || []) {
    let m = /^BM25 #(\d+)$/.exec(reason);
    if (m) rb = Number(m[1]);
    m = /^向量 #(\d+)$/.exec(reason);
    if (m) rv = Number(m[1]);
    if (reason.startsWith('点名实体：')) named = true;
  }
  return { rb, rv, named, boosted: hit.scores.entityBoost > 0 };
};
const shape = (hit) => {
  const ranks = rankFromReasons(hit);
  return {
    id: hit.chunk.id,
    score: hit.score,
    bm25: hit.scores.bm25,
    vector: hit.scores.vector,
    rrf: hit.scores.rrf,
    entityBoost: hit.scores.entityBoost,
    ...ranks,
  };
};
const modes = {
  search: (q, k) => retriever.search(q, k).map(shape),
  bm25: (q, k) => retriever.searchBM25(q, k).map(shape),
  vector: (q, k) => retriever.searchVector(q, k).map(shape),
};

const goldenCases = cases.map((c) => {
  const results = {};
  for (const k of ks) for (const [mode, fn] of Object.entries(modes)) results[`${mode}@${k}`] = fn(c.question, k);
  return {
    id: c.id,
    question: c.question,
    shouldRefuse: c.shouldRefuse,
    style: c.style,
    expectChunkIds: c.expectChunkIds || [],
    results,
  };
});

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const answerable = goldenCases.filter((c) => !c.shouldRefuse);
const expectedSets = new Map(cases.map((c) => [c.id, new Set(c.expectChunkIds || [])]));
const atK = (hits, set, k) => hits.slice(0, k).some((h) => set.has(h.id));
const firstRank = (hits, set) => {
  const i = hits.findIndex((h) => set.has(h.id));
  return i < 0 ? 0 : i + 1;
};
const evalKs = [1, 3, 5, 10, 50];
const rows = answerable.map((c) => {
  const hits = c.results['search@50'];
  const set = expectedSets.get(c.id);
  return { id: c.id, style: c.style, top: hits[0] || null, rank: firstRank(hits, set), atK: Object.fromEntries(evalKs.map((k) => [k, atK(hits, set, k)])) };
});
const recall = Object.fromEntries(evalKs.map((k) => [`recall@${k}`, mean(rows.map((r) => (r.atK[k] ? 1 : 0)))]));
const mrr = mean(rows.map((r) => (r.rank ? 1 / r.rank : 0)));
const styles = {};
for (const style of ['colloquial', 'keyword']) {
  const sub = rows.filter((r) => r.style === style);
  if (!sub.length) continue;
  styles[style] = { cases: sub.length, ...Object.fromEntries(evalKs.map((k) => [`recall@${k}`, mean(sub.map((r) => (r.atK[k] ? 1 : 0)))])) , mrr: mean(sub.map((r) => (r.rank ? 1 / r.rank : 0))) };
}
const top1s = answerable.map((c) => c.results['search@50'][0]).filter(Boolean);
const frozenAt = new Date().toISOString();
const metrics = {
  frozenAt,
  ks,
  counts: { total: goldenCases.length, answerable: answerable.length, refuse: goldenCases.length - answerable.length },
  recall,
  mrr,
  styles,
  evalKs,
  top1Bm25Range: [Math.min(...top1s.map((h) => h.bm25)), Math.max(...top1s.map((h) => h.bm25))],
  retrievalDepthForMetrics: 50,
  definitions: {
    recall: 'answerable cases only; 1 if any expectChunkIds appears within top-k',
    mrr: 'answerable cases only; reciprocal 1-based rank of the first expected chunk in top-50, else 0',
  },
};

const meta = {
  generatedAt: frozenAt,
  nodeVersion: process.version,
  embeddedBy: 'node tools/make-golden.mjs',
  source: {
    workbenchCommit: '99dc648e585747ff6d058a5e64f0a04910d4d652',
    embedSha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(workbenchDir, 'server/lib/rag/embed.mjs'))).digest('hex'),
    retrieveSha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(workbenchDir, 'server/lib/rag/retrieve.mjs'))).digest('hex'),
    chunksSha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(privateDir, 'chunks-552.json'))).digest('hex'),
  },
  ks,
  modes: ['search', 'bm25', 'vector'],
  scoreScalingForComparison: 1e6,
};
fs.writeFileSync(outPath, JSON.stringify({ meta, cases: goldenCases }, null, 1) + '\n');
fs.writeFileSync(metricsPath, JSON.stringify(metrics, null, 2) + '\n');
console.log(JSON.stringify({ outPath, metricsPath, counts: metrics.counts, recall, mrr, styles }, null, 2));

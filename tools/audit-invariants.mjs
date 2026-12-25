#!/usr/bin/env node
/**
 * Test-level invariant audit of the frozen golden (and, via compare-golden,
 * the Rattle output that is identical to it).
 *
 * This is NOT a formal proof. It records:
 *  - every result group has length <= its k
 *  - every returned id exists in the 552 chunks and is unique in its group
 *  - all five score fields are finite
 *  - rounded score order is non-increasing
 *  - recall@5 / MRR recomputed from search@50 equals metrics.json
 *
 * The original comparator sorts on the unrounded f64 score. Printed scores are
 * rounded to 6 places, so ties after rounding need not be in id order; we count
 * those and do not treat them as a failure. Tie-break reproducibility is
 * covered by byte-identical repeated runs and the exact golden order match.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const goldenPath = arg('golden', path.join(ROOT, 'fixtures/private/golden.json'));
const chunksPath = arg('chunks', path.join(ROOT, 'fixtures/private/chunks-552.json'));
const metricsPath = arg('metrics', path.join(ROOT, 'fixtures/private/metrics.json'));
const reportPath = arg('report', path.join(ROOT, 'evidence/invariant-audit.json'));

const golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));
const goldenMetrics = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
const chunks = JSON.parse(fs.readFileSync(chunksPath, 'utf8'));
const chunkIds = new Set(chunks.map((c) => c.id));
const result = {
  at: new Date().toISOString(),
  kind: 'test-level audit, not a formal proof',
  chunks: chunks.length,
  uniqueChunkIds: chunkIds.size,
  cases: golden.cases.length,
  groups: 0,
  hits: 0,
  failures: [],
  info: { roundedScoreTies: 0, roundedTiesNotIdOrdered: 0 },
};
const fail = (m) => result.failures.push(m);
if (chunks.length !== 552 || chunkIds.size !== 552) fail(`chunk count ${chunks.length} / unique ${chunkIds.size}`);
for (const c of golden.cases) {
  for (const [key, hits] of Object.entries(c.results)) {
    result.groups++;
    const k = Number(key.split('@')[1]);
    if (hits.length > k) fail(`${c.id} ${key}: length ${hits.length} > k ${k}`);
    const seen = new Set();
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      result.hits++;
      if (!chunkIds.has(h.id)) fail(`${c.id} ${key} #${i}: unknown id ${h.id}`);
      if (seen.has(h.id)) fail(`${c.id} ${key}: duplicate id ${h.id}`);
      seen.add(h.id);
      for (const f of ['score', 'bm25', 'vector', 'rrf', 'entityBoost']) {
        if (!Number.isFinite(h[f])) fail(`${c.id} ${key} #${i}: ${f} is not finite`);
      }
      if (i > 0) {
        const p = hits[i - 1];
        if (h.score > p.score) fail(`${c.id} ${key} #${i}: score order increases`);
        if (h.score === p.score) {
          result.info.roundedScoreTies++;
          if (!(p.id < h.id)) result.info.roundedTiesNotIdOrdered++;
        }
      }
    }
  }
}

const evalKs = goldenMetrics.evalKs || [1, 3, 5, 10, 50];
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const rows = golden.cases.filter((c) => !c.shouldRefuse).map((c) => {
  const hits = c.results['search@50'];
  const expected = new Set(c.expectChunkIds || []);
  const rank = hits.findIndex((h) => expected.has(h.id)) + 1;
  return { rank, at: Object.fromEntries(evalKs.map((k) => [k, hits.slice(0, k).some((h) => expected.has(h.id))])) };
});
const recall = Object.fromEntries(evalKs.map((k) => [`recall@${k}`, mean(rows.map((r) => (r.at[k] ? 1 : 0)))]));
const mrr = mean(rows.map((r) => (r.rank ? 1 / r.rank : 0)));
if (JSON.stringify(recall) !== JSON.stringify(goldenMetrics.recall)) fail('recall does not match metrics.json');
if (mrr !== goldenMetrics.mrr) fail('MRR does not match metrics.json');
result.metrics = { recall, mrr };

fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
process.exit(result.failures.length ? 1 : 0);

#!/usr/bin/env node
/**
 * Compare the Rattle CLI's TSV output with the Node golden.
 *
 * The five score fields are compared as integer e-6 units. Ranks and flags are
 * exact. By default every score must match exactly; --tol-e6 allows a small
 * absolute difference to expose (but not hide) last-ulp differences between
 * Math.log and Rattle's ln.
 *
 * Exit: 0 equal, 1 different, 2 usage/parse.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback;
};
const goldenPath = arg('golden', path.join(ROOT, 'fixtures/private/golden.json'));
const metricsPath = arg('metrics', path.join(ROOT, 'fixtures/private/metrics.json'));
const rattlePath = arg('rattle', path.join(ROOT, 'rattle-output.tsv'));
const reportPath = arg('report', path.join(ROOT, 'fixtures/private/compare-report.json'));
const tol = Number(arg('tol-e6', '0'));
const limit = Number(arg('limit', '25'));

const golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));
const goldenMetrics = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
const lines = fs.readFileSync(rattlePath, 'utf8').split(/\r?\n/);
if (lines[0] !== 'RATRET-OUT\t1') {
  console.error(`unexpected header: ${JSON.stringify(lines[0])}`);
  process.exit(2);
}
const got = new Map();
let current = null;
for (let ln = 1; ln < lines.length; ln++) {
  const line = lines[ln];
  if (!line) continue;
  const f = line.split('\t');
  if (f[0] === 'Q') {
    const key = `${f[1]}|${f[2]}@${f[3]}`;
    current = { qid: f[1], mode: f[2], k: Number(f[3]), expectedCount: Number(f[4]), hits: [] };
    if (got.has(key)) {
      console.error(`duplicate group ${key}`);
      process.exit(2);
    }
    got.set(key, current);
  } else if (f[0] === 'H') {
    if (!current) {
      console.error(`hit before group at line ${ln + 1}`);
      process.exit(2);
    }
    if (Number(f[1]) !== current.hits.length) {
      console.error(`position out of sequence at line ${ln + 1}`);
      process.exit(2);
    }
    current.hits.push({
      pos: Number(f[1]),
      id: f[2],
      scoreE6: Number(f[3]),
      bm25E6: Number(f[4]),
      vectorE6: Number(f[5]),
      rrfE6: Number(f[6]),
      boostE6: Number(f[7]),
      rb: Number(f[8]),
      rv: Number(f[9]),
      named: f[10] === '1',
      boosted: f[11] === '1',
    });
  } else {
    console.error(`bad line ${ln + 1}: ${f[0]}`);
    process.exit(2);
  }
}

const fields = ['scoreE6', 'bm25E6', 'vectorE6', 'rrfE6', 'boostE6'];
const goldFields = ['score', 'bm25', 'vector', 'rrf', 'entityBoost'];
const mismatches = [];
let comparedGroups = 0;
let comparedHits = 0;
let maxScoreDiff = 0;
const perFieldDiffs = Object.fromEntries([...fields, 'rb', 'rv', 'named', 'boosted'].map((x) => [x, 0]));
const perModeDiffs = {};

for (const c of golden.cases) {
  for (const [key, gHits] of Object.entries(c.results)) {
    const gkey = `${c.id}|${key}`;
    const gotGroup = got.get(gkey);
    if (!gotGroup) {
      mismatches.push({ case: c.id, key, kind: 'missing group' });
      continue;
    }
    got.delete(gkey);
    comparedGroups++;
    const g = gHits.map((h) => ({
      id: h.id,
      scoreE6: Math.round(h.score * 1e6),
      bm25E6: Math.round(h.bm25 * 1e6),
      vectorE6: Math.round(h.vector * 1e6),
      rrfE6: Math.round(h.rrf * 1e6),
      boostE6: Math.round(h.entityBoost * 1e6),
      rb: h.rb,
      rv: h.rv,
      named: h.named,
      boosted: h.boosted,
    }));
    if (gotGroup.expectedCount !== g.length || gotGroup.hits.length !== g.length) {
      mismatches.push({ case: c.id, key, kind: 'length', golden: g.length, rattle: gotGroup.hits.length, declared: gotGroup.expectedCount });
    }
    const n = Math.min(g.length, gotGroup.hits.length);
    for (let i = 0; i < n; i++) {
      comparedHits++;
      const a = g[i];
      const b = gotGroup.hits[i];
      if (a.id !== b.id) {
        mismatches.push({ case: c.id, key, pos: i, field: 'id', golden: a.id, rattle: b.id });
        perFieldDiffs.id = (perFieldDiffs.id || 0) + 1;
        perModeDiffs[key] = (perModeDiffs[key] || 0) + 1;
        continue;
      }
      for (let fi = 0; fi < fields.length; fi++) {
        const f = fields[fi];
        const d = Math.abs(a[f] - b[f]);
        if (d > maxScoreDiff) maxScoreDiff = d;
        if (d > tol) {
          mismatches.push({ case: c.id, key, pos: i, id: a.id, field: f, golden: a[f], rattle: b[f], diff: b[f] - a[f] });
          perFieldDiffs[f]++;
          perModeDiffs[key] = (perModeDiffs[key] || 0) + 1;
        }
      }
      for (const f of ['rb', 'rv', 'named', 'boosted']) {
        if (a[f] !== b[f]) {
          mismatches.push({ case: c.id, key, pos: i, id: a.id, field: f, golden: a[f], rattle: b[f] });
          perFieldDiffs[f]++;
          perModeDiffs[key] = (perModeDiffs[key] || 0) + 1;
        }
      }
    }
  }
}
for (const [key, g] of got) mismatches.push({ key, kind: 'extra group', hits: g.hits.length });

// Metrics from Rattle's search@50 groups, using the same definitions as make-golden.
const evalKs = goldenMetrics.evalKs || [1, 3, 5, 10, 50];
const atK = (hits, set, k) => hits.slice(0, k).some((h) => set.has(h.id));
const firstRank = (hits, set) => {
  const i = hits.findIndex((h) => set.has(h.id));
  return i < 0 ? 0 : i + 1;
};
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
// Reparse for metric calculation (the comparison map deletes visited entries).
const allGroups = new Map();
current = null;
const rows = [];
for (let ln = 1; ln < lines.length; ln++) {
  const f = (lines[ln] || '').split('\t');
  if (f[0] === 'Q') {
    current = { qid: f[1], mode: f[2], k: Number(f[3]), hits: [] };
    allGroups.set(`${f[1]}|${f[2]}@${f[3]}`, current);
  } else if (f[0] === 'H' && current) {
    current.hits.push({ id: f[2] });
  }
}
for (const c of golden.cases) {
  if (c.shouldRefuse) continue;
  const group = allGroups.get(`${c.id}|search@50`);
  const set = new Set(c.expectChunkIds || []);
  const rattleHits = group ? group.hits : [];
  rows.push({
    id: c.id,
    style: c.style,
    rank: firstRank(rattleHits, set),
    atK: Object.fromEntries(evalKs.map((k) => [k, atK(rattleHits, set, k)])),
  });
}
const recall = Object.fromEntries(evalKs.map((k) => [`recall@${k}`, mean(rows.map((r) => (r.atK[k] ? 1 : 0)))]));
const mrr = mean(rows.map((r) => (r.rank ? 1 / r.rank : 0)));
const styles = {};
for (const style of ['colloquial', 'keyword']) {
  const sub = rows.filter((r) => r.style === style);
  if (!sub.length) continue;
  styles[style] = { cases: sub.length, ...Object.fromEntries(evalKs.map((k) => [`recall@${k}`, mean(sub.map((r) => (r.atK[k] ? 1 : 0)))])) , mrr: mean(sub.map((r) => (r.rank ? 1 / r.rank : 0))) };
}
const metricsMatch =
  JSON.stringify(recall) === JSON.stringify(goldenMetrics.recall) &&
  mrr === goldenMetrics.mrr;

const report = {
  at: new Date().toISOString(),
  rattle: path.basename(rattlePath),
  toleranceE6: tol,
  comparedGroups,
  expectedGroups: golden.cases.length * Object.keys(golden.cases[0].results).length,
  comparedHits,
  mismatchCount: mismatches.length,
  fields: perFieldDiffs,
  modes: perModeDiffs,
  maxScoreDiffE6: maxScoreDiff,
  metrics: { recall, mrr, styles, matchesGolden: metricsMatch },
  samples: mismatches.slice(0, limit),
};
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, samples: undefined }, null, 2));
console.log(`samples (${Math.min(limit, mismatches.length)} of ${mismatches.length}):`);
for (const m of mismatches.slice(0, limit)) console.log(JSON.stringify(m));
process.exit(mismatches.length === 0 ? 0 : 1);

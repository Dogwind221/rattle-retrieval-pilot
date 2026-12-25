#!/usr/bin/env node
/**
 * Freeze the 552-chunk corpus and the 56-question set into:
 *   - fixtures/private/chunks-552.json  (readable snapshot for audit)
 *   - fixtures/private/retrieval-input.bin  (the Rattle CLI's input)
 *   - fixtures/private/fixture-manifest.json
 *
 * This script does not change the Workbench. It reads the historical
 * knowledge snapshot that rebuilds exactly the published 552 chunk ids.
 *
 * The knowledge snapshot and the chunks contain business data. Do not publish
 * fixtures/private.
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
const knowledgePath = arg('knowledge');
const compliancePath = arg('compliance');
const workbenchDir = arg('workbench', path.join(ROOT, 'reference', 'Dw-LiveWorkbench'));
const outDir = arg('out', path.join(ROOT, 'fixtures', 'private'));
const questionsPath = arg('questions', path.join(ROOT, 'fixtures', 'questions-56.json'));
const expectedIdsPath = arg('chunk-ids', path.join(ROOT, 'fixtures', 'expected-chunk-ids-552.json'));

if (!knowledgePath || !compliancePath) {
  console.error('usage: node tools/build-fixture.mjs --knowledge <knowledge.json> --compliance <compliance.json> [--out <dir>]');
  process.exit(2);
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const { buildChunks } = await import(pathToFileURL(path.join(workbenchDir, 'server/lib/rag/chunk.mjs')).href);

const kb = readJson(knowledgePath);
const compliance = readJson(compliancePath);
const chunks = buildChunks(kb, { compliance });
const expected = readJson(expectedIdsPath);
const questions = readJson(questionsPath);
const expectedChunks = expected.chunks;
const gotIds = chunks.map((c) => c.id);
const expectedIds = expectedChunks.map((c) => c.id);

if (chunks.length !== 552) throw new Error(`expected 552 chunks, got ${chunks.length}`);
if (expected.total !== 552) throw new Error(`expected-chunk-ids file says total=${expected.total}`);
if (JSON.stringify([...gotIds].sort()) !== JSON.stringify([...expectedIds].sort())) {
  const missing = expectedIds.filter((id) => !gotIds.includes(id));
  const extra = gotIds.filter((id) => !expectedIds.includes(id));
  throw new Error(`chunk ids do not match: missing=${missing.slice(0, 3)} extra=${extra.slice(0, 3)}`);
}
const sameOrder = JSON.stringify(gotIds) === JSON.stringify(expectedIds);
const cases = questions.cases;
if (cases.length !== 56) throw new Error(`expected 56 questions, got ${cases.length}`);
const byId = new Map(chunks.map((c) => [c.id, c]));
const semanticMismatches = [];
for (const c of cases) {
  for (const id of c.expectChunkIds || []) {
    const chunk = byId.get(id);
    if (!chunk) throw new Error(`${c.id}: unknown expected chunk ${id}`);
    if (c.expectText && !chunk.text.includes(c.expectText)) {
      semanticMismatches.push({ case: c.id, chunk: id, expectText: c.expectText });
    }
    if ((c.expectTypes || []).length && !c.expectTypes.includes(chunk.type)) {
      throw new Error(`${c.id}: expectTypes mismatch for ${id}`);
    }
  }
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'chunks-552.json'), JSON.stringify(chunks, null, 1) + '\n');

/* --------------------------------------------------------------------------
 * Binary input for the Rattle program. All integers are little-endian u32
 * unless noted. A "bytes" value is u32 length followed by that many UTF-8
 * bytes. Layout:
 *   magic  8 bytes  "RATRET01"
 *   u32    number of chunks
 *   repeat: bytes id; bytes sourceId; bytes title; bytes text
 *   u32    number of queries
 *   repeat: bytes id; bytes question
 *   u32    count of k values; repeat: u32 k
 * ------------------------------------------------------------------------*/
const parts = [];
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  parts.push(b);
};
const bytes = (s) => {
  const b = Buffer.from(s, 'utf8');
  u32(b.length);
  parts.push(b);
};
parts.push(Buffer.from('RATRET01', 'ascii'));
u32(chunks.length);
for (const c of chunks) {
  bytes(c.id);
  bytes(c.sourceId);
  bytes(c.title);
  bytes(c.text);
}
u32(cases.length);
for (const c of cases) {
  bytes(c.id);
  bytes(c.question);
}
const ks = [8, 50];
u32(ks.length);
for (const k of ks) u32(k);
const input = Buffer.concat(parts);
fs.writeFileSync(path.join(outDir, 'retrieval-input.bin'), input);

const manifest = {
  generatedAt: new Date().toISOString(),
  chunkCount: chunks.length,
  questionCount: cases.length,
  chunkIdsMatchExpected: true,
  chunkOrderMatchesExpected: sameOrder,
  warning: {
    kind: 'stale-golden-expectText',
    detail: 'The published 56-question labels fail their own expectText semantic guard on this 552-chunk snapshot (and on the current 577-chunk data). This is pre-existing label drift, not something this fixture changes.',
    affectedCases: [...new Set(semanticMismatches.map((x) => x.case))],
    mismatchCount: semanticMismatches.length,
    mismatches: semanticMismatches,
  },
  ks,
  provenance: {
    workbenchCommit: '99dc648e585747ff6d058a5e64f0a04910d4d652',
    workbenchRepo: 'https://github.com/Dogwind221/Dw-LiveWorkbench',
    knowledgeSnapshot: {
      pathAsUsed: knowledgePath,
      sha256: sha256(fs.readFileSync(knowledgePath)),
      note: 'migration backup snapshot dated 2026-10-18; it rebuilds exactly 552 chunk ids. The current live knowledge.json is 577 chunks and is NOT the 552 fixture.',
    },
    compliance: {
      pathAsUsed: compliancePath,
      sha256: sha256(fs.readFileSync(compliancePath)),
    },
    questions: {
      pathAsUsed: questionsPath,
      sha256: sha256(fs.readFileSync(questionsPath)),
      source: 'data/eval/kb-golden.json at the pinned Workbench commit',
    },
    expectedChunkIds: {
      pathAsUsed: expectedIdsPath,
      sha256: sha256(fs.readFileSync(expectedIdsPath)),
      generatedAt: expected.generatedAt,
      source: 'data/eval/_chunk-ids.json at the pinned Workbench commit',
    },
  },
  outputs: {
    chunksJsonSha256: sha256(fs.readFileSync(path.join(outDir, 'chunks-552.json'))),
    retrievalInputSha256: sha256(input),
    retrievalInputBytes: input.length,
  },
};
fs.writeFileSync(path.join(outDir, 'fixture-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

const types = {};
for (const c of chunks) types[c.type] = (types[c.type] || 0) + 1;
console.log(JSON.stringify({ chunkCount: chunks.length, types, questionCount: cases.length, sameOrder, inputBytes: input.length, ...manifest.outputs }, null, 2));

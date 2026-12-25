# Rattle Runs on Windows, but Its Proofs Don't: Notes from a Retrieval-Kernel Migration

Rattle's launch demos were a verified zlib, a verified ray tracer, and a compiler written in the language itself. I had no kernel, driver, or crypto library to rewrite, so I picked the least glamorous module I know well: the retrieval kernel inside Dw-LiveWorkbench.

It is two files: `embed.mjs` (188 lines) and `retrieve.mjs` (328 lines). Pure computation, deterministic output, and a regression set of 552 chunks and 56 questions. Perfect material for a "JavaScript to Rattle" pilot.

One boundary first: **this is not a story about porting the Rattle compiler to Windows.**

Anthropic's official Rattle preview targets x86-64 Linux only. It does not even ship an official binary; bootstrapping from source takes 4–6 hours and 32 GiB of RAM. The compiler I actually used is Rattle Foundation's community preview `0.1.0-preview.2`. Its Windows package builds and runs programs. When you type `cargo-rattle prove`, it stops and tells you that Windows has no verified model. All proofs in this story ran on Linux — specifically, GitHub Actions' Ubuntu runner.

Running and proving are two different things. That boundary is where this pilot's gains and losses both begin.

---

## 1. Why the retrieval kernel: pure, small, testable

Rattle looks like Rust and adds dependent types. A function can have `requires` / `ensures` contracts, with proofs written in the accompanying AnTT language. Its real goal is to carry a guarantee from memory safety up to "the function actually satisfies the promise you wrote." It is not designed to replace TypeScript or Python, and it cannot prove everything.

Rewriting Dw-LiveWorkbench's HTTP layer or LLM orchestration would make little sense: the value is in networking, UI, and prompts, not in low-level semantics. The retrieval kernel is the right size:

- **Pure computation**: no network, no IO, no model calls.
- **Deterministic**: the same text produces the same hashes, scores, and ranking.
- **Already has a golden set**: 552 chunks and 56 labeled questions.
- **Real semantics**: signed n-gram hashing into a 512-dimensional vector, BM25, weighted RRF, entity boosting, and entity guarantees. Not a toy.

**Scope: only the default configuration of `embed.mjs` and `retrieve.mjs`.** `chunk.mjs` (corpus chunking), HTTP, UI, and the LLM answer layer were not migrated. The tunables of `createRetriever` (`k1`, `b`, `rrfK`, channel weights, `maxGrams`, and so on) became constants at their defaults. This is not a "Rattle replaces Node" declaration; it is a bounded experiment.

---

## 2. The golden set needed archaeology: today's live corpus is not 552 chunks

The data I found did not match the README:

- Running `buildChunks` on the live `knowledge.json` produced **577 chunks**.
- The seed in the repo produced **539 chunks**, missing 13 ids referenced by the labels.
- Only `_migrate-backup-2026-10-18…/data/knowledge.json` rebuilt **552 chunks**, with exactly the same order as the 552 ids in `data/eval/_chunk-ids.json`.

So "the existing 552-chunk corpus" is not an adjective. It is a specific snapshot: the migration backup from 2026-10-18, plus the `compliance.json` that is byte-identical to the live one. I froze that snapshot into `chunks-552.json`, a binary input, and a manifest with SHA-256 hashes. Every number below refers to that frozen input.

I then ran the Node reference and reproduced the README baseline:

| Metric | Value |
|---|---|
| Questions | 56 (38 answerable, 18 labeled refuse) |
| Corpus | 552 chunks: region 4, mountain 221, product 190, topic 12, compliance 125 |
| recall@1 / @3 / @5 / @10 / @50 | 0.631579 / 0.868421 / **0.973684** / 0.973684 / 1.0 |
| MRR (first hit inside top-50) | **0.761842** |
| README's claim | recall@5 0.974, MRR 0.762 |

The numbers matched, so I had the right snapshot.

Then a second problem: **the labels have drifted too.** Each answerable case in `kb-golden.json` has an `expectText` semantic guard — the expected chunk's body must contain a phrase. On the 552 snapshot, **18 of 56 cases failed that check**. For example, c03 expects `mountain:laobanzhang#0` to contain a phrase about "style lineages," but that text now lives in the Bulang mountain entry, not the Laobanzhang chunk. The current 577-chunk data fails the same way.

In other words, the original `rag-eval.mjs` would fatal at its semantic guard. This is **pre-existing label drift**, not something the Rattle port caused. I did not edit a single label to "make it pass." The parity test only uses the raw outputs of `createRetriever(chunks)`, while the metrics use `expectChunkIds` as an acceptable-hit set. The report lists all 18 failing cases separately. If you reproduce this, know that first.

---

## 3. The real porting work is three small JavaScript behaviors

Rattle's `#![dialect(Rust)]` makes the language easy to pick up: Rust-style syntax, standard collections, iterators. The things that decide whether output is bit-for-bit equal are JavaScript details.

### UTF-16, not UTF-8 length

JavaScript's `str.length`, `charCodeAt`, and `slice` count **UTF-16 code units**. The string n-gram tokenizer depends on that length, and FNV-1a reads `charCodeAt(i)` for each unit. Rattle's `String` is UTF-8; slicing by bytes or by `char` would diverge.

I used `type Gram = Vec<u16>` for each n-gram: lowercase, `encode_utf16()`, then do all length/slice/hash operations on the `u16` sequence. This corpus has no non-BMP code points and no non-ASCII character whose `toLowerCase` changes it, so the fixture matches exactly. I have not proved equivalence for general Unicode casing or surrogate pairs, and would not extrapolate it.

### Float32Array rounds at every step

JavaScript's vector is a `Float32Array`. `vec[idx] += sign * weight` reads the f32, promotes it to double, adds, and rounds back to f32. If the Rattle version first casts `weight` to f32 and then performs an f32 addition, the last digit can change.

I kept JavaScript's semantics:

```rattle
vec[idx] = ((vec[idx] as f64) + sign * *weight) as f32;
```

Cosine and BM25 use f64, and their addition order follows the original code. There was no "while we're here" optimization. That is why the output matches to the 1e-6 output precision instead of merely having a similar ranking.

### JS Map insertion order leaks into the floats

JS `Map` preserves insertion order. `embed` walks `tf` keys in first-occurrence order, and the FNV vector accumulates in that same order. Rattle's `HashMap` lookup is fast, but its iteration order is not insertion order. A literal translation could start differing at the last bit.

So I keep a `Vec` of first-occurrence grams, and use `HashMap` only for counts and lookups. The entity lexicon is an ordered `Vec` too, because it decides which hit gets the entity bonus and the entity guarantee. No unordered iteration ever affects a result.

Also, the original comparator is "**unrounded** score descending, then chunk id lexicographically." Output is rounded to six decimals, so the golden data contains 132 adjacent pairs with equal rounded scores, two of which are not in id order. That is expected: their unrounded scores differ. Do not use the six-decimal display to re-derive the sort.

---

## 4. 9,274 hits, all equal: how the differential test worked

I did not put JSON into Rattle; that would drag in an unnecessary JSON parser. Instead:

1. Run the original Node `buildChunks` to produce the 552 chunk objects.
2. Export a simple binary input: little-endian u32 length prefixes plus UTF-8, holding the chunks, the 56 questions, and the k list `[8, 50]`.
3. The Rattle program reads it, builds the index, runs three entry points, and writes TSV:
   - 56 questions × 2 k values × 3 entry points (search / BM25 / vector) = **336 groups**;
   - **9,274 hits** in total.
4. For every hit I compare ten fields: id; five scores (compared as integers via `Math.round(x * 1e6)`); the BM25 and vector ranks; and two booleans (named entity, entity-boosted).

Result: **0 differences**, maximum score difference 0. Recomputing recall@5 and MRR from Rattle's `search@50` gives the same 0.973684 / 0.761842.

This is not just "is there a hit in the top five." The order is identical; ranks and entity flags are identical. Two repeated runs give the same TSV SHA-256: `6BAC7E1F…E6CC55`. An invariant audit also checked that all 336 groups fit within k, that every id exists in the 552-chunk set and is unique within its group, that all five scores are finite, and that rounded scores are non-increasing. Everything passed.

At this point the migration looked done.

But Rattle's pitch is not "it runs"; it is "it proves." At that moment my 1,000 lines of Rattle contained **zero `ensures` clauses**. `cargo-rattle prove` could still print `Proved` for the whole program — a safety-level verdict — while `cargo-rattle status` listed all 36 functions as `no-contract`. It proved the absence of undefined behavior, not that the answers were correct.

---

## 5. Contracts from zero to five: a length fact lost and found

### 5.1 First: make `embed_tokens` guarantee 512 dimensions

I started with the simplest shape property: `embed_tokens` always returns a 512-dimensional vector.

```rattle
fn embed_tokens(tokens: &[Gram], idf: &HashMap<Gram, f64>, binary_tf: bool) -> Vec<f32>
    ensures dimension { length result ≡ 512 }
{
    // ...
}
```

The first `prove` failed with one goal left: `goal returns-clause-dimension`. Rattle's loop invariant starts as `⊤` (trivially true, saying nothing). The checker knew a lot happened inside the loops, but not that the vector was still 512 elements long afterward.

I added loop invariants: every loop that can touch `vec` keeps `length now.vec ≡ 512`. Then it went through. Along the way, a small stumble: `⊤` is not in scope by default; add `from RattleGenerated.Prelude use ThisTarget, ⊤`.

The lesson: **Rattle failures usually give you one short goal. Ask "what doesn't it know?" before writing more code.**

### 5.2 Then add top-k contracts to `search`

Next I gave all three search entry points a bounded-length contract:

```rattle
fn search(&self, query: &str, k: usize) -> Vec<Hit>
    requires { k > 0 }
    ensures top_k { length result ≤ k }
```

`search_bm25` and `search_vector` each got `ensures top_k` as well. The `requires { k > 0 }` is necessary: JavaScript's original `search(q,0)` with a named entity can return one item because `out.length >= 0` triggers `out.pop()` on an empty array before `push`. I did not reproduce that odd edge; the golden test only uses k=8 and k=50, and `run` skips k=0. **That is a known behavioral difference, and it belongs in the report.**

Adding the top-k contracts failed again. `search` has a string of `while` and `for` loops: build candidates, copy the top k, guarantee an item for tied entities, find the best chunk, turn candidates into `Hit`s. Every loop's invariant starts at `⊤`. I wrote an invariant for each, with these as the core:

```text
loop-q:      length out ≡ q  ×  q ≤ k
loop-id:     length out ≤ k
loop-r:      length out ≤ k
loop-r-then-guaranteed:
             length hits + length r-iterator ≡ length out  ×  length out ≤ k
loop-q-2:    length hits ≡ q  ×  q ≤ k
```

Here `r-iterator` is Rattle's model of what remains in `for r in &out`. It is not a variable in the code, but you can mention it in an invariant.

After that, the checker was down to one goal:

```text
goal loop-r-then-guaranteed-init, line 859
```

### 5.3 The root cause isn't in `search`, it's in `sort_fused`

The goal is named `-init`, not `-preserved`. It says that, on entry to the loop that builds `Hit`s, the invariant `length hits + length r-iterator ≡ length out` cannot even be established.

Looking just before the loop, there is a call on `out`:

```rattle
self.sort_fused(&mut out, true);
```

`sort_fused` had no contract and took `&mut Vec<Candidate>`. To a caller, a function without an `ensures` may do anything legal to its `&mut` vector — push, pop, clear — even though in reality it only calls `sort_by`. So the `length out ≤ k` fact known before the sort was no longer known afterwards. The log lists a chain of `no longer known` facts; the vector length is in it.

The fix was not to touch `search`'s invariants. It was to give the callee a promise to make to callers:

```rattle
fn sort_fused(&self, list: &mut Vec<Candidate>, use_rrf: bool)
    ensures keeps_len { length list.new ≡ length list.old }
{
    // ...
}
```

Then `loop-r-then-guaranteed-init` passed.

This was the most valuable failure of the pilot: **proof is modular. A function without a contract is not only an unproved function; its callers have to assume the worst. If a caller needs a fact to survive a call, the callee must return it in an `ensures`.**

### 5.4 Final state

After `sort_fused`, the Linux CI output:

```text
Proved `retrieval_pilot` (5 steps, 16.1s)
5 proved, 0 proved up to assumptions, 0 unproved, 31 with no contract, 0 foreign
```

The five proved contracts:

| Function | Contract | Meaning |
|---|---|---|
| `embed_tokens` | `ensures dimension { length result ≡ 512 }` | every embedding has 512 dimensions |
| `sort_fused` | `ensures keeps_len { length list.new ≡ length list.old }` | sorting loses or adds no candidates |
| `search` | `requires { k > 0 }`; `ensures top_k { length result ≤ k }` | fused search returns at most k hits |
| `search_bm25` | `ensures top_k { length result ≤ k }` | BM25 channel returns at most k hits |
| `search_vector` | `ensures top_k { length result ≤ k }` | vector channel returns at most k hits |

The baseline (zero contracts) also had a `Proved retrieval_pilot` verdict: 5 steps, 20.1 seconds, 36 `no-contract` functions. That means the program passed the safety-level check on top of the Rust dialect and standard-library contracts. **But the distance between "safety-level Proved" and "satisfies my functional promise" is exactly those five contracts.**

---

## 6. What Windows can and cannot do here

This is the other half of the title.

### 6.1 Official Rattle is for Linux; Windows builds come from the Foundation community

- Anthropic's official Rattle preview: x86-64 Linux only, bootstrapped from source. Its own docs list 16 GiB as the minimum for getting started; the full bootstrap needs 32 GiB and 4–6 hours.
- Rattle Foundation `0.1.0-preview.2` ships a 51.4 MB Windows zip: use `build.cmd` for a single file, or `cargo-rattle build/run` for packages. Running `cargo-rattle prove` stops with `prove is for Linux only` (nothing models Windows, so nothing is proved) and exits 1.
- The proof kit is a Linux tarball — 297 MiB compressed for `0.1.0-preview.2`, about 3 GB unpacked — containing `rattle`, `cargo-rattle`, `std/`, the `prove/` proof kit, and `antt`.

So my workflow was:

> **Windows: edit, `cargo-rattle build`, run, and differential-test.**  
> **Linux: `cargo-rattle prove` and the final verdict.**

The final proofs ran on a GitHub Actions `ubuntu-24.04` runner, triggered by `workflow_dispatch`. One iteration downloads the package, checks sha256, unpacks, runs `cargo-rattle prove`, and uploads the proof log — around 60 seconds per round. Every failure and final proof log is in the materials.

### 6.2 Three Windows→Linux routes I tried

**WSL: tempting, but no admin.**

On this Windows machine the `Microsoft-Windows-Subsystem-Linux` optional feature is disabled, and `wsl --install` needs an administrator. Installing the Microsoft WSL Appx per-user with `Add-AppxPackage` returned `0x80073D28` (administrator required). A per-user silent MSI install of WSL then failed with 1603/1406 while writing `HKLM\...\Lxss`. Running the `wsl.exe` from inside the msix directly produced `REGDB_E_CLASSNOTREG`.

Conclusion: **without admin, switch routes; don't call a workaround a "trick."**

**QEMU + WHPX: can reach a shell, but the environment tax is high.**

I downloaded a portable QEMU 11.1.4, used WHPX acceleration, an Ubuntu 24.04 minimal cloud image, and cloud-init NoCloud-Net (delivered through SMBIOS as `ds=nocloud-net;s=http://10.0.2.2:.../`), with hostfwd 2222→22. Cloud-init injected a user and an SSH key; public-key auth was still rejected, so I got in through plink with a password. The most representative error on the way was:

```text
failed loading SDL3 library
```

The portable package ships `sdl2.dll`, but the QEMU executable wants SDL3. After adding the Windows x64 SDL3 runtime, `qemu-system-x86_64.exe --version` worked; `-accel whpx -machine pc -cpu max -display none` successfully booted a VM.

In the end this route did not prove anything: inside the guest, downloading the 311 MB GitHub package through slirp got 4 MB in 10 minutes; downloading on the host was slow too. **If you turn this into a tutorial, the point is not "it boots." It is: don't download hundreds of megabytes of toolchain through a slow QEMU user-mode network.** I handed that part to Actions, where the whole job — download, verify, unpack, prove — takes about 60 seconds.

**The native Windows Foundation package: genuinely the easiest route.**

No admin, no WSL, no VM. Unzip, then `cargo-rattle build` just works. My final Rattle executable was built by `cargo-rattle build` on Windows; a run took about 5.7 seconds to index 552 chunks and answer all 56 questions × two k values × three entry points.

### 6.3 Small Windows gotchas

- **Proof files must be LF.** My first CI run died at `proofs/Lib.antt:1:66`:

  ```text
  error: carriage return (U+000D): use LF line endings
  ```

  Windows PowerShell's `Set-Content` wrote CRLF. Fix: write LF explicitly and add `.gitattributes` with `eol=lf` for `.rt/.antt/.json/.yml`. This looks tiny, but anyone writing Rattle proofs on Windows will hit it.
- **`⊤` is not in default scope.** Add `from RattleGenerated.Prelude use ThisTarget, ⊤`, otherwise an invariant using it fails to resolve.
- **One `.exe` is not a port.** The Foundation Windows package's `rattle.exe` and `rattle_host.dll` are the community port's work, not this pilot's. Its `prove` explicitly refuses Windows. Bringing Rattle's *proofs* to Windows would need a formal model of Windows; that is not a packaging problem.
- **Do not compare verdicts across compiler versions.** Official `3237c149` and Foundation `af85f4ed…` are different compilers. Every proof and number here comes from Foundation `0.1.0-preview.2`.

---

## 7. What was *not* proved, and what not to claim

The gains are clear: 9,274 hits all equal, metrics reproduced, five contracts proved. The losses deserve equal space.

1. **Finite scores are not proved.** All five score fields are finite across 9,274 outputs — that is a test result, not a theorem. Proving it would need floating-point bounds for the BM25 denominator, the logarithm, and the cosine sum. That is not a one-line annotation.
2. **The ordering relation itself is not proved.** I did not write and prove a postcondition saying "sorted by unrounded score descending, ties by id ascending." `sort_fused` is proved only to preserve length. The evidence is that all 336 groups match Node's order exactly and two runs are byte-identical.
3. **"Same input, same output" is not a theorem.** Two runs with the same SHA-256 and an exact match to the Node golden are still empirical evidence.
4. **"Indexes are in bounds" is not "never panics."** Rattle's Rust dialect inserts runtime checks, and the whole-program `Proved` is a memory-safety-level verdict. I did not use `#[total]`, and did not prove panic-freedom for all inputs.
5. **Only the frozen 552-chunk / 56-question fixture was tested.** Empty corpora, malformed input, other k values, non-BMP code points, every optional parameter, and `chunk.mjs` remain out of scope. The official compiler was not re-tested.
6. **Rattle itself is a research preview.** `Proved` rests on assumptions about the checker, standard library, and proof kit; it is not an audit or a production-readiness endorsement.

In one sentence: **this is a small experiment that proved shape properties — not a proof that the retrieval engine can replace production.**

---

## 8. If I did it again: a checklist for the next person

1. **Freeze the corpus before writing code.** Identify which snapshot is "552 chunks" and hash it; otherwise the metrics are meaningless.
2. **Differential-test first, prove later.** Full functional equality is the foundation; otherwise you may only prove that a different, wrong program meets its own contract.
3. **Start with the smallest shape contract.** Something as simple as `length result ≡ 512` surfaces loop invariants, imports, and toolchain friction at the lowest cost.
4. **Give `&mut` callees contracts.** Whenever the caller loses a length or ordering fact, check whether the callee simply has no `ensures`.
5. **Put `prove` on Linux.** Run `build/run` on Windows; do not bet a day on WSL admin rights or QEMU networking.
6. **Pin versions and row numbers.** Rattle's standard library may not be the same tomorrow; record `cargo-rattle --version`, the commit, and package SHA-256 in the log.
7. **Do not write test evidence up as a theorem.** Saying "not proved" is fine; claiming "proved" when it is not is not.

---

## 9. Reproduction materials

- Rattle source: `rattle/src/main.rt` (Rust dialect, about 1,000 lines)
- Loop invariants: `rattle/proofs/Invariants.antt`
- Golden differ: `tools/compare-golden.mjs`; report: `fixtures/private/compare-report.json` (local only, not included in the public repository; 0 differences)
- Proof records: `evidence/runs/51599113839/proof.log` (final success), `evidence/runs/51598196326/proof.log` (the `loop-r-then-guaranteed-init` failure — the start of Section 5)
- Baseline: `evidence/runs/51596646311/proof.log` (zero contracts, `Proved retrieval_pilot`)
- Conclusions and limitations: `REPORT.md`
- Code, logs, and this article: https://github.com/Dogwind221/rattle-retrieval-pilot

The 552 chunk bodies are local business data and are not distributed with the public repository. The public materials are the 56-question set, the chunk ID list, source code, scripts, proof logs, and all summary numbers. The point is not to paste 552 bodies; it is to make each step repeatable.

---

**Version note (2026-12-24)**: Rattle Foundation `0.1.0-preview.2+af85f4ed9041`; Dw-LiveWorkbench commit `99dc648e…`. Rattle is moving quickly; numbers and syntax are for this version and the attached logs.

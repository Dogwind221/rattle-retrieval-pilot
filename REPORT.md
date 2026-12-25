# 验证报告 — Rattle 检索内核迁移试点

> **公开版说明**：本仓库不包含私有语料正文与 `fixtures/private/` 下的数据；本报告保留统计数字、审计结论和证明证据。

日期：2026-12-24（Asia/Hong_Kong）
范围：`Dw-LiveWorkbench/server/lib/rag/embed.mjs` + `retrieve.mjs` 的默认配置。

## 1. 先说结论

1. **功能平移是成功的。** 552 块、56 题、k=8 与 k=50、三个入口（`search` / `searchBM25` /
   `searchVector`）共 **336 组、9274 条 hit**，与 Node 参考实现的 6 位小数输出逐字段相同：
   0 个 id 不同、0 个分值差、0 个名次/实体标记差。Rattle 输出重算的 recall@5 为
   **0.973684**、MRR **0.761842**，与 README 的 0.974 / 0.762 一致。
2. **证明资产也有产出，但只覆盖了一部分承诺。** Linux Rattle Foundation 0.1.0-preview.2
   的 `cargo-rattle prove` 给出 `Proved retrieval_pilot`；其中 5 个带契约函数全部
   **proved**（`embed_tokens` 定长 512、`sort_fused` 保长、三个 `search*` 的长度 ≤ k），
   其他 31 个函数没有写契约。整程序的默认 verdict 只是安全级证明，不能当成功能正确性。
3. **“分数有限、排序关系、同输入同输出”仍是测试证据，不是定理。** 9274 条分数全有限、
   顺序 100% 跟 Node 一致、重复运行输出 SHA-256 相同；但没有把它们写成并证明为 Rattle
   后置条件。请按这个边界理解“已证”。
4. **数据有两个既有问题。** 552 块只存在于 2026-10-18 的迁移备份快照（现在 live 577、
   seed 539）；并且 56 题标注的 `expectText` 守卫在 552 快照上有 18 题失败（在 577 上也失败）。
   本次只把题目和 `expectChunkIds` 当成评测标签，报告指标时说明这一点，没有改任何标签
   来“凑通过”。

## 2. 参照物和版本

| 项 | 值 |
|---|---|
| Workbench commit | `99dc648e585747ff6d058a5e64f0a04910d4d652` |
| `embed.mjs` / `retrieve.mjs` 的 SHA-256 前缀 | `00b6fe70…` / `e1b912e7…`（与本地工作目录一致） |
| 编译器 | Rattle Foundation `0.1.0-preview.2+af85f4ed9041`，commit `af85f4ed9041bf7df397a6970f3e016a6bbbc3bd` |
| Windows 包 SHA-256 | `3322bc405f150385acb5e304ddab8dc5dbf1b10bbc75e21187eb7cd05106ec1a`（下载后核对通过） |
| Linux 包 SHA-256 | `66f6d9ab1eab50afab4fb327db193996cc01487e0e582042742ddf9201189d79`（workflow 中 `sha256sum -c` 通过） |
| 上游 | Anthropic `anthropics/rattle` 初始预览 commit `3237c149…`；Foundation 是社区延续 fork，**不是官方** |

为什么不是 Anthropic 官方编译器：官方公开预览只有 x86-64 Linux 源构建（4–6 小时、32 GiB
内存，16 GiB 官方明确说不够；本机是 16 GiB Windows）。在 Windows 上能运行程序的是 Rattle
Foundation 的 Windows 包（官方未提供）；证明用同一个 Foundation 的 Linux 包在 GitHub Actions
`ubuntu-24.04` 上做。**本报告没有声称结果已在 Anthropic 官方编译器上复测。**

## 3. 语料/标签的恢复与既有问题

### 3.1 552 块是哪一个快照

- 从 `server/lib/rag/chunk.mjs` 的 `buildChunks` 重算：
  - `data/tenants/default/knowledge.json`（live 164.8 KB）→ 577 块，多出 25 块；
  - `data/tenants/default/seed/knowledge.json` → 539 块，少 13 个 id；
  - `_migrate-backup-2026-10-18T08-40-00/data/knowledge.json`（152.7 KB）→ **552 块**，与
    `data/eval/_chunk-ids.json` 的 552 个 id **顺序完全一致**；
    与 live 的 `compliance.json` 组合也 552；backup 和 live 的 compliance 文件逐字节相同。
- `fixtures/private/fixture-manifest.json` 记录了实际输入路径与 SHA-256（knowledge 快照、
  compliance、问题集、chunk id 清单、生成的 chunks/二进制输入）。
- `_chunk-ids.json` 的 `generatedAt` 是 `2026-10-16T11:33:45Z`；552 快照文件时间为
  2026-10-18 迁移备份；这是能重建 552 的现存最新物证。当前 workbench 线上数据已继续变动。

### 3.2 `expectText` 已漂移（既有问题，不是本次引入）

用 552 快照检查原 `kb-golden.json` 的语义守卫（`chunk.text.includes(expectText)`）：
**18/56 题失败**：c03、c04、c05、c06、c11、c12、c16、c17、c18、c27、c28、c29、c30、c32、
c33、c34、c35、c43。例：c03 期望 `mountain:laobanzhang#0` 含「风格谱系」，但现在的
`mountain:laobanzhang#0`（包括 577 的 live 版本）不含；该词在布朗山产区条目而非老班章块里。
全量备份快照上也都是这 18 题失败。`rag-eval.mjs` 的语义守卫会据此 fatal，所以 current
golden 和 current 语料本来就对不上——**不要拿 `rag-eval` 的失败当本次 Rattle 移植的失败**。

本试点把 `expectChunkIds` 当作“可接受命中集合”，仅用于指标；逐题对拍用的是
`createRetriever(chunks)` 的返回值，与 `expectText` 无关。建议 Workbench 后续重新对齐
`expectText`（或删掉这项易漂移守卫后改用 id 约束），不要在本次迁移里偷改标签。

### 3.3 指标复现

用 552 块和 Node `createRetriever`、默认配置、`search(q,50)` 的 top-k 评估：

| 指标 | 值 |
|---|---|
| recall@1 / @3 / @5 / @10 / @50 | 0.631579 / 0.868421 / **0.973684** / 0.973684 / 1.0 |
| MRR（top-50 首命中） | **0.761842** |
| colloquial（35 题）recall@5 / MRR | 0.971429 / 0.741429 |
| keyword（3 题）recall@5 / MRR | 1.0 / 1.0 |
| 应答题 / 拒答标注 | 38 / 18 |

README 自述 recall@5=0.974、MRR=0.762、552 块、56 题，与 552 快照吻合。Rattle 版输出
重算得到完全相同的数字（`compare-golden.mjs` 的 `metrics.matchesGolden=true`）。

## 4. 对拍：做了什么，没做什么

### 4.1 输入边界

- 使用 Workbench 原 `buildChunks(kb,{compliance})` 生成 552 个 chunk 对象，保留
  `id/sourceId/title/text` 等字段；**没有**重写 `chunk.mjs`。
- 冻结为 `fixtures/private/retrieval-input.bin`：小端 u32 长度前缀 + UTF-8；先 552 个
  chunk，再 56 个 (id, question)，再 k 列表 [8,50]。Rattle 版只解析这个文件。
- 脚本读取的是历史备份，不是线上 577，也不改 Workbench 目录。

### 4.2 比对了哪些字段

每个 `(case, mode, k)`：按顺序逐条比较

`id`、`score`、`bm25`、`vector`、`rrf`、`entityBoost`（后 5 个先按 JSON 的
`Math.round(x*1e6)` 变成定点整数）、`rb`、`rv`（BM25/向量名次）、`named`、`boosted`。

结果（`fixtures/private/compare-report.json`）：

- `comparedGroups=336`，`expectedGroups=336`，`comparedHits=9274`；
- `mismatchCount=0`，`maxScoreDiffE6=0`，所有字段差异计数 0；`tol-e6` 默认 0。
- 模式和 k：`search@8`、`search@50`、`bm25@8`、`bm25@50`、`vector@8`、`vector@50`。
- 说明：输出是 6 位小数精度；这证明的是“到输出约定精度为止的全字段相等”，不是底层 f64
  每个 bit 的相等证明。原始 JS `round(...)` 会把分数量化到 1e-6，我们连同量化结果一起比。

### 4.3 重放/审计

- 重复运行两次（同一个 exe、同一个输入）输出的 SHA-256 都是
  `6BAC7E1F4345841D02743BB0BE6FF3A96FCDE868BA41F566E8E22167B5E6CC55`，
  `Get-FileHash` 核对相同。
- `tools/audit-invariants.mjs`（`evidence/invariant-audit.json`）：552 个 chunk id 唯一；
  336 组的长度都不超过 k；9274 条里 id 全在 552 集合内、组内不重复、5 个分值全有限；
  rounded score 全部非升序；recall/MRR 重算等于 metrics。
- **注意 132 个“舍入后同分”相邻对**，其中 2 对不是 id 升序（例如 c01 bm25@50 的
  `mountain:bingdao-nuowu#0` 与 `mountain:nannuoshan#0`）。这不是不稳定：原比较器在
  **未舍入** 的 `Math.log` 分上比较，`round` 只是输出展示；同分的 id 兜底也在未舍入值上。
  对拍证明 Rattle 与 Node 的排名顺序完全一致；它不证明“6 位小数显示值同分时仍按 id 升序”，
  因为原实现就不是这样的定义。

## 5. 正式证明（Rattle 0.1.0-preview.2，Linux）

### 5.1 基线与最终 verdict

在 Actions 上 `cargo-rattle prove` 的原始输出（完整日志在 evidence）：

- **基线**（run 51596646311，0 个契约）：`Proved retrieval_pilot (5 steps, 20.1s)`。36 个
  函数全 `no-contract`，说明只到“安全级 + 标准库契约”的整程序 verdict，不是功能证明。
- **最终**（run 51599113839）：`Proved retrieval_pilot (5 steps, 16.1s)`；后置状态：
  `5 proved, 0 proved up to assumptions, 0 unproved, 31 with no contract, 0 foreign`。

证明的信任链来自 `cargo-rattle prove` 的声明：checker 未验证、标准库/逻辑来自随包
proof kit，需看 `rattle/docs/THREAT_MODEL.md`。这里是 0.1.0-preview.2 的早期研究预览。

### 5.2 已证的 5 条契约

源代码在 `rattle/src/main.rt`，循环不变量在 `rattle/proofs/Invariants.antt`。

| 函数 | 契约 | 含义 |
|---|---|---|
| `embed_tokens` (387 行) | `ensures dimension { length result ≡ 512 }` | 任何文本嵌入都返回恰好 512 维（`DIM`） |
| `Index::sort_fused` (728 行) | `ensures keeps_len { length list.new ≡ length list.old }` | 排序改变顺序但不丢失/增加候选；这是能证明 `search` 的 top-k 长度的桥 |
| `Index::search` (745 行) | `requires { k > 0 }`; `ensures top_k { length result ≤ k }` | 融合检索返回最多 k 条；k=0 被契约排除（原 JS 在点名实体的 k=0 时会返回 1 条，见下） |
| `Index::search_bm25` (876 行) | `ensures top_k { length result ≤ k }` | 单 BM25 通道 ≤ k |
| `Index::search_vector` (920 行) | `ensures top_k { length result ≤ k }` | 单向向量通道 ≤ k |

证明需要的不变量（`rattle/proofs/Invariants.antt`）：`embed_tokens` 的循环中 `vec` 长度
保持 512；`search_bm25` / `search_vector` 的 `loop-pos` 中 `length hits ≡ pos × pos ≤ k`；
`search` 的 `loop-q`、`loop-id`、`loop-r`、`loop-r-in-Some`、`loop-p-then-guaranteed` 保持
`length out ≤ k`；`loop-r-then-guaranteed` 保持 `length hits + length r-iterator ≡ length out`；
`loop-q-2` 保持 `length hits ≡ q × q ≤ k`。这些是本次手写并让 checker 通过的全部不变量。

### 5.3 实现中因证明做的改变（以及影响）

- `search` 增加 `requires { k > 0 }`。`run` 的循环遇到 `k == 0` 直接 `continue`。
  JS 原版 `search(q,0)` 在 `entityGuarantee` 下可能返回 1 条（`out.length >= 0` 时先 pop
  再 push），这是一个奇怪的边界；本试点不声称覆盖这个边界，**golden 只用 k=8 和 50**。
- 为证明 `search` 的 top-k，需要知道 `sort_fused` 前后 `out` 长度不丢，因此给了
  `sort_fused` 保长契约；没有改算法语义。
- 这两处之外，Rattle 版为逐值对拍保留了原逻辑（包括实体加分、每个实体只给前 2 块、
  每实体保底 1 条、对 `id` 字典序兜底）。

### 5.4 没有证明的部分（请勿外推）

1. **分数有限**：没有 `ensures` 证明 5 个 f64 字段 finite；只在 9274 条输出上检查了有限性，
   且 `e6` 取整和 Rattle 的 float 运算都受 Rattle 的 dialect 语义约束。要正式证明需要给每个
   分数建立上界/无 NaN 的浮点 spec，本次没做。
2. **排序稳定 / 排序正确的关系**：没有把“按未舍入 score 降序、同分 id 升序”写成并可证
   后置条件；证据是 336 组顺序与 Node 完全一致 + 两次运行同字节。`sort_fused` 只证保长，
   没有证 permutation 以外的有序性；它在 `Vec::sort_by` 的排序关系也不在本次手写契约里。
3. **同输入同输出**：没有写“纯函数相等”的形式定理；实测两次输出 SHA-256 相同，Node
   黄金也逐值一致。
4. **索引不越界**：Rattle Rust 方言的运算符/索引会产生运行时检查，整程序 `Proved` 的
   安全级 verdict 覆盖内存安全（越界不会造成 UB，会按 dialect 规则 abort/panic）；
   没证明“所有输入下永不 panic”，也没有把每个索引的 in-bounds 关系单独作为后置条件。
5. **一般性**：只在 552 块/56 题的冻结语料上对拍。没有覆盖其他 k、空语料、异常输入、
   非 BMP 码点、Unicode 大小写边界、其他 options（k1/b/wBM25/maxGrams/binaryTf/entity*）、
   `chunk.mjs` 的分块逻辑、question generation、HTTP 等。
6. **官方编译器**：没有在 Anthropic 官方初始预览编译器上试（理由见 §2）。

## 6. 失败和代价（给复现者的导航）

证明迭代不是一次到位；保留的失败日志见 `evidence/runs/`：

| Run | 结果 | 原因/意义 |
|---|---|---|
| 51596646311 | success | 0 契约基线；整程序 Proved；36 no-contract |
| 51597011128 | failure | 首次给 `embed_tokens` 长度契约，循环不变量还是 ⊤ → 只差返回长度目标 |
| 51597288577 | failure | `Invariants.antt` 缺 `⊤` 的导入（已在 `RattleGenerated.Prelude` 加上） |
| 51597474713 | success | `embed_tokens` 定长 512 证明通过 |
| 51597798630 | failure | 给三个 search 加 top-k，只缺 loop invariants；从 run view 读取日志 |
| 51598196326 | failure | 写完 loop invariants 后，只剩 `loop-r-then-guaranteed-init`；原因是 sort 后长度事实丢失，需 `sort_fused` 保长契约 |
| 51598453871 | success | 加 `sort_fused` 保长后 5 契约全部 proved；proof 21.6s |
| 51599113839 | success（最终） | workflow 加 “status after”，证明 16.1s，5 proved / 0 unproved / 31 no-contract |

Actions 的运行时间（含下载 Rattle 311 MB、解包、证明）约 60 秒一次；私有仓库里保存了
审批者可见的日志 artifact。`tools/ci-sync-prove.mjs` 只是本地绕开受限 git 网络
（GitHub 443 聪明 HTTP 本机连接失败）做同步和取日志，不是复现证明的必需部分。

## 7. 建议的下一步（按优先级）

1. 若要继续验证“分数有限/排序关系”，先在 `specs/` 写一个可读的排序关系与分数上界，再
   逐个函数加 `ensures`；不要直接把本次的测试结论改写成契约。
2. 以这份 552 快照为准，修复 Workbench 的 18 个 stale `expectText` 标签（或把语义守卫改为
   仅检查 id/不可变字段），否则 `rag-eval.mjs` 会一直在语义检查处 fatal。
3. 若要把 Rattle 版用于生产，需要脱离 research preview、确认 Linux-only 的部署形态、
   重新评估 `to_lowercase` 的一般 Unicode 等价性、并把 `chunk.mjs` 和其余 options 也按
   同样方法冻结/对拍。
4. 当前价值更高的结论是：**这是一项可复现的迁移验证方法，不是可以替换 Workbench 生产
   实现的理由**。

## 8. 关键证据清单

| 证据 | 位置 |
|---|---|
| 最终证明原始日志（含 status after） | `evidence/runs/51599113839/proof.log`，`run.json` |
| 基线证明（0 契约） | `evidence/runs/51596646311/proof.log` |
| 对拍报告（0 差异） | `fixtures/private/compare-report.json`（git 忽略）；摘要会复述在 README |
| 552 快照 / 输入 / 黄金 / 指标 | `fixtures/private/{chunks-552.json,retrieval-input.bin,golden.json,metrics.json}` |
| 输入/来源 hashes | `fixtures/private/fixture-manifest.json` |
| 不变量与现象审计 | `evidence/invariant-audit.json` |
| 最终 checks 摘要（哈希/run id/计数） | `evidence/final-checks.json` |
| workflow | `.github/workflows/prove.yml` |
| 源码契约 | `rattle/src/main.rt`、`rattle/proofs/Invariants.antt` |
| 重复运行哈希 | 终端记录 `6BAC7E1F4345841D02743BB0BE6FF3A96FCDE868BA41F566E8E22167B5E6CC55`（两次） |

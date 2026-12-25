# Rattle retrieval pilot — Dw-LiveWorkbench embed + retrieve

> **公开版说明**：本仓库不包含私有语料正文。`fixtures/private/`（552 块正文、二进制输入、黄金输出、指标）已被排除；这里只保留源码、脚本、问题集、chunk id 清单、统计结果和证明日志。

把 [Dw-LiveWorkbench](https://github.com/Dogwind221/Dw-LiveWorkbench) 检索内核的两个默认算法
（`server/lib/rag/embed.mjs` 188 行 + `server/lib/rag/retrieve.mjs` 328 行）迁到 Rattle，
用 552 块语料、56 条问题做黄金对拍，并补上可检查的契约。

**没有迁移的部分：** `chunk.mjs`、Word/JSON 解析之外的语料构建、HTTP、UI、LLM answer 层、
Workbench 其他模块，以及 `createRetriever` 的非默认参数组合。

## 结论（2026-12-24）

| 项目 | 结果 |
|---|---|
| Node 基线 | recall@5 **0.973684**、MRR **0.761842**、recall@50 1.0，复现 README 的 0.974 / 0.762 |
| 逐值对拍 | 56 题 × 2 个 k（8、50）× 3 个模式 = **336 组、9274 条 hit**，与 Node 黄金输出 **0 处不同**（6 位小数的 5 个分值、顺序、名次、实体标记全比） |
| 重复运行 | 两次输出 SHA-256 相同：`6BAC7E1F…E6CC55` |
| 整程序证明 | GitHub Actions 上的 Linux Rattle Foundation 0.1.0-preview.2：`Proved retrieval_pilot` |
| 明文契约（已证） | 5 个函数：`embed_tokens` 返回定长 512；`sort_fused` 不改长度；`search` / `search_bm25` / `search_vector` 返回不超过 k |
| 未正式证明 | f64 分数有限、排序关系的后置条件、同输入同输出的定理（均有对拍或重复运行证据，见下） |

结论的边界、证据编号和未决事项在 [REPORT.md](REPORT.md)；每次证明检查的原始日志在
[evidence/runs/](evidence/runs/)。

技术文章草稿：[ARTICLE.md](ARTICLE.md)（标题《Rattle 在 Windows 上能跑，但证明不在
Windows 上：一次迁移试点的得与失》）。英文版：[ARTICLE.en.md](ARTICLE.en.md)。

公开仓库：[github.com/Dogwind221/rattle-retrieval-pilot](https://github.com/Dogwind221/rattle-retrieval-pilot)。

## 目录

| 路径 | 内容 |
|---|---|
| [ARTICLE.md](ARTICLE.md) | 面向发表的中文技术文章 |
| [ARTICLE.en.md](ARTICLE.en.md) | English adaptation for dev.to |
| [rattle/src/main.rt](rattle/src/main.rt) | 唯一的 Rattle 源码（`#![dialect(Rust)]`），约 1000 行 |
| [rattle/Rattle.json](rattle/Rattle.json) | Rattle Foundation 包配置 |
| [rattle/proofs/Lib.antt](rattle/proofs/Lib.antt) | 打开默认 tactic |
| [rattle/proofs/Invariants.antt](rattle/proofs/Invariants.antt) | `embed_tokens` 和三个 `search*` 的循环不变量 |
| [tools/build-fixture.mjs](tools/build-fixture.mjs) | 从 Workbench `buildChunks` 冻结 552 块；输出 Rattle 的二进制输入 |
| [tools/make-golden.mjs](tools/make-golden.mjs) | 用 Node 参考实现生成黄金输出和指标 |
| [tools/compare-golden.mjs](tools/compare-golden.mjs) | 解析 Rattle TSV、逐字段对拍、从 Rattle 输出重算指标 |
| [tools/audit-invariants.mjs](tools/audit-invariants.mjs) | 黄金/输出现象审计：长度、ID、有限性、非升序 |
| [tools/ci-sync-prove.mjs](tools/ci-sync-prove.mjs) | 本机 CI 驱动（Contents API + Actions）；不是复现所必需 |
| [.github/workflows/prove.yml](.github/workflows/prove.yml) | 真正的 Linux 证明配方 |
| [evidence/final-checks.json](evidence/final-checks.json) | 最终哈希、run id、计数、警示的机器可读摘要 |
| [reference/Dw-LiveWorkbench/](reference/Dw-LiveWorkbench/) | Workbench 在 commit `99dc648e…` 的 `server/lib` 等参考快照（MIT） |
| [fixtures/questions-56.json](fixtures/questions-56.json) | 原样复制的问题集（公开评测资产） |
| [fixtures/expected-chunk-ids-552.json](fixtures/expected-chunk-ids-552.json) | 原样的 552 个 chunk id 清单 |
| `fixtures/private/` | **git 忽略**：552 块正文、二进制输入、黄金值、指标、对拍报告；含业务语料，不要发布 |

## 版本与来源

- **被测代码**：Dw-LiveWorkbench commit `99dc648e585747ff6d058a5e64f0a04910d4d652`；
  `embed.mjs` SHA-256 `00b6fe70…`，`retrieve.mjs` SHA-256 `e1b912e7…`。与 Workbench 原始仓库中的同名文件相比，SHA-256 前缀一致（见 `fixtures/private/fixture-manifest.json`）。
- **552 块语料**：Workbench 的 2026-10-18 迁移备份 `data/knowledge.json` 加 `data/tenants/default/compliance.json` 重建，`buildChunks` 出来恰好 552 个、与
  `data/eval/_chunk-ids.json` 的 552 个 id **顺序也一致**。当前 live 是 577 块，seed 是 539 块，
  都不是 552 快照。
- **编译器**：Rattle **Foundation** `v0.1.0-preview.2`（commit `af85f4ed9041…`），
  Windows 包看 SHA-256 `3322bc40…`，Linux 包看 `66f6d9ab…`。这是 Anthropic
  [anthropics/rattle](https://github.com/anthropics/rattle) `3237c149…` 之后由社区延续的 fork；
  **不是 Anthropic 官方构建**，正式证明也没有在官方编译器上复测。
- 官方初始预览没有 Windows 编译器，也从源码构建（约 4–6 小时、32 GiB 内存）才可用；
  本机 16 GiB Windows 没有可用的 Linux 工具链，所以证明检查放在 GitHub Actions 的
  `ubuntu-24.04`（WHPX 虚拟机也试过，但最终证明基线是 Actions 里的，见 REPORT）。

## 一键复现（本机已有私有夹具）

先看 `fixtures/private/` 是否存在；若没有，按下一节重建。以下命令在项目根目录执行。

```powershell
# 1) 用 Rattle 的 Rust 方言编译（Windows 上 --unproved；只说明能运行，不是证明）
$env:PATH = "<rattle-x86_64-windows>;$env:PATH"
Push-Location rattle
cargo-rattle build
Pop-Location

# 2) 跑 Rattle 版，输出 TSV（输入也是 Node 版 buildChunks 的结果，只做了二进制编码）
rattle\target\debug\retrieval_pilot.exe fixtures\private\retrieval-input.bin rattle-output.tsv

# 3) 逐值对拍 + 重算指标
node tools/compare-golden.mjs
node tools/audit-invariants.mjs
```

`compare-golden.mjs` 在 0 处不同时退出 0。严格模式是 `--tol-e6 0`（默认）；`--tol-e6 1`
只是用来诊断可能存在的最后一位浮点差，本次不需要。

### 重建私有夹具

```powershell
node tools/build-fixture.mjs `
  --knowledge "<workbench>\_migrate-backup-2026-10-18T08-40-00\data\knowledge.json" `
  --compliance "<workbench>\data\tenants\default\compliance.json"

node tools/make-golden.mjs
```

这会生成 `fixtures/private/chunks-552.json`、`retrieval-input.bin`、`golden.json`、
`metrics.json`、`fixture-manifest.json`。`fixtures/private/` 被 `.gitignore` 排除；只提交了
不含正文的公开问题集、chunk id 清单和参考代码。

### 在 Linux 上做正式证明

仓库内 workflow 也可手动运行（私有仓库或 fork 后）：

```sh
# 在 ubuntu-24.04、CPU 有 AVX2 的机器
curl -fsSL -o /tmp/rattle.tar.xz \
  https://github.com/rattle-foundation/rattle/releases/download/v0.1.0-preview.2/rattle-x86_64-linux.tar.xz
echo "66f6d9ab1eab50afab4fb327db193996cc01487e0e582042742ddf9201189d79  /tmp/rattle.tar.xz" | sha256sum -c -
cd /tmp && tar -xJf rattle.tar.xz
export PATH="/tmp/rattle-x86_64-linux:$PATH"
cd <this-repo>/rattle
cargo-rattle prove
cargo-rattle status
```

本次最后一次证明是 run 51599113839（日志见 [evidence/runs/51599113839/proof.log](evidence/runs/51599113839/proof.log)）；
基线（0 契约，仅内存安全级整程序判定）是 run 51596646311（日志见 [evidence/runs/51596646311/proof.log](evidence/runs/51596646311/proof.log)）。
这些运行发生在这个项目的开发期私有仓库中，原始 proof.log 已随本公开仓库一并保留。

## 移植时的关键决定

- **UTF-16 语义**：JS `charCodeAt`、`.length`、n-gram 切片都按 UTF-16 code unit；Rattle 的
  `Gram = Vec<u16>` 保留这一点，`normalize` 先 `to_lowercase()` 再 `encode_utf16()`。本语料里
  非 ASCII 字符没有被 `toLowerCase` 改写、也没有非 BMP 码点；因此这组夹具与 JS 完全一致，
  但一般 Unicode 大小写 / 代理对的等价性没有证明。
- **Float32 向量**：JS 的 `Float32Array +=` 是用 double 加完再舍入到 float32；Rattle 版也这样
  做（不是先转 f32 再相加）。余弦与 BM25 用 f64，顺序与 JS 源码一致。
- **顺序**：JS Map 的插入顺序会决定 FNV 累加顺序与实体词表；Rattle 版用 `Vec` 保持首次出现
  顺序，`HashMap` 只用于查找，不用于对结果有影响的迭代。
- **比较/排序**：与原 `compare` 完全一致：原始（未舍入）分数降序，同分按 chunk.id 字典序。
  `search` 的实体加分、每个实体前 2 块加分、每个点名实体保底，全部保留。
- 输出不打印 `reasons` 或完整 chunk 对象；比较的是参与算法结果的字段。

## 隐私与发布

`fixtures/private/`（552 块正文、黄金值、对拍报告）来自用户本地经营语料，**不在 git 里**，
也不应该被上传到任何公开仓库或第三方服务。私有 GitHub 仓库只包含代码、公开问题集、
chunk id 清单、参考代码和证明日志，不含 chunks 正文。若要把本试点公开，请删除/重新生成
`fixtures/private` 并先确认 Workbench 数据的许可与敏感性。

## License / attribution

- 本试点新增的 Rattle 源码、脚本和文档：**MIT**，见 [LICENSE](LICENSE)。
- Dw-LiveWorkbench 参考快照：MIT，见 [reference/Dw-LiveWorkbench/LICENSE](reference/Dw-LiveWorkbench/LICENSE)。
- Rattle / AnTT：Apache-2.0（Rattle Foundation 预览包与上游 LICENSE/NOTICE）。
- 引用上游时保留其原许可证与 NOTICE；公开仓库请同时保留本节与 [reference/Dw-LiveWorkbench/LICENSE](reference/Dw-LiveWorkbench/LICENSE)。

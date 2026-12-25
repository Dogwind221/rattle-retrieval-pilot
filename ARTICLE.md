# Rattle 在 Windows 上能跑，但证明不在 Windows 上：一次迁移试点的得与失

Rattle 刚开源时，最抓眼球的演示是经过证明的 zlib、一个光线追踪器，以及一个从零写起的编译器。我没有内核、驱动或密码库要写，于是挑了自己最熟的一个“不性感”的模块：Dw-LiveWorkbench 里的检索内核。

它只有两个文件：`embed.mjs` 188 行，`retrieve.mjs` 328 行。纯计算、确定性、有 552 块语料和 56 条问题的标注集——看起来正适合拿来做一次“从 JavaScript 到 Rattle”的迁移实验。

先说边界：**这不是把 Rattle 编译器移植到 Windows 的故事。**

Anthropic 的 Rattle 官方预览只支持 x86-64 Linux，连官方预编译包都没有，要花 4–6 小时、32 GiB 内存从源码自举。我实际使用的是 Rattle Foundation 的社区预览版 0.1.0-preview.2：Windows 包可以编译、运行程序；但只要遇到 `cargo-rattle prove`，它就停下来，告诉你 Windows 没有验证模型。本文的证明全部在 Linux（GitHub Actions 的 Ubuntu runner）上完成。

能跑和能证明，是两件事。这次试点的“得”与“失”，都从这道边界开始。

---

## 1. 为什么挑检索核：要纯，要小，要能对拍

Rattle 是一门长得像 Rust、带依赖类型的语言。函数可以用 `requires` / `ensures` 写契约，证明写在配套的 AnTT 里；它最想做的事，是把“内存安全”一路做到“函数确实满足你写下的承诺”。它不是什么都能证明，也不是为替换 TypeScript 或 Python 设计的。

拿它重写 Dw-LiveWorkbench 的 HTTP 层或 LLM 编排没有意义：价值在网络、在 UI、在提示词，不在底层语义。检索内核刚刚好：

- **纯计算**：没有网络、没有 IO、没有模型调用；
- **确定性**：同样的文本得到同样的哈希、分数与排序；
- **可对拍**：它的回归数据里本来就有 552 个 chunk 和 56 条问题；
- **有真实的语义**：带符号 n-gram 哈希向量、BM25、加权 RRF、实体加分和保底名次——不是玩具算法。

**迁移范围只包括 `embed.mjs` 和 `retrieve.mjs` 的默认配置。** `chunk.mjs`（语料分块）、HTTP、UI、LLM 回答层都没迁；`createRetriever` 里那些可调参数（`k1`、`b`、`rrfK`、各通道权重、`maxGrams` 等）被固定成默认值。这篇不是“Rattle 能替代 Node”的宣言，只是一次有边界的验证。

---

## 2. 黄金集先要“考古”：现在的 552 块并不在线上

做这次实验时，我看到的数据和 README 里写的对不上：

- 线上 `knowledge.json` 跑 `buildChunks` 是 **577 块**；
- 仓库里的 seed 是 **539 块**，还少了 13 个被标注引用的 id；
- 只有 `_migrate-backup-2026-10-18…/data/knowledge.json` 能重建出 **552 块**，而且 id 顺序与 `data/eval/_chunk-ids.json` 的 552 个 id 完全一致。

所以“现有 552 块语料”不是一个形容词，而是一份具体的快照：2026-10-18 的迁移备份 + 与 live 完全相同的 `compliance.json`。我把这份快照冻结下来，生成 `chunks-552.json`、二进制输入和一份带 SHA-256 的 manifest。之后所有数字都以这份冻结输入为准。

然后我把 Node 版跑了一遍，复现了 README 的基线：

| 指标 | 数值 |
|---|---|
| 题目数 | 56（38 条应答题，18 条拒答题） |
| 语料 | 552 块：region 4、mountain 221、product 190、topic 12、compliance 125 |
| recall@1 / @3 / @5 / @10 / @50 | 0.631579 / 0.868421 / **0.973684** / 0.973684 / 1.0 |
| MRR（top-50 内首个命中） | **0.761842** |
| README 自述 | recall@5 0.974、MRR 0.762 |

数字对上了，说明我找对了快照。

但还有第二个问题：**标签本身也在漂移。** 原 `kb-golden.json` 里每道应答题都有 `expectText` 做“语义守卫”，要求期望 chunk 的正文包含某个词。用 552 快照检查，**56 题里有 18 题的 `expectText` 不成立**。例如 c03 期望 `mountain:laobanzhang#0` 含“风格谱系”，但这段文字现在在布朗山产区条目里，不在老班章块里；换成当前 577 块也一样失败。

也就是说，原版 `rag-eval.mjs` 会在语义守卫处直接 fatal。这是**之前就存在的标签漂移**，不是 Rattle 迁移造成的。我没有改任何标签“凑通过”：对拍只依赖 `createRetriever(chunks)` 的返回值，指标用 `expectChunkIds` 当可接受命中集合，并在报告里单独列出这 18 个失效题。读者如果要复现，请先知道这一点。

---

## 3. 真正花心思的，不是语法，是三个 JavaScript 小动作

Rattle 的 `#![dialect(Rust)]` 很好上手：Rust 风格的语法、标准集合、迭代器都能用，某些检查变成运行时检查。真正决定“能不能逐值一致”的，是几个 JS 细节。

### UTF-16，而不是 UTF-8 长度

JS 的 `str.length`、`charCodeAt`、`slice` 都按 **UTF-16 code unit** 计数。字符串 n-gram 分词依赖这个长度，FNV-1a 也逐 unit 取 `charCodeAt(i)`。Rattle 的 `String` 是 UTF-8，直接按字节或按 `char` 切都会偏。

我在 Rattle 里用 `type Gram = Vec<u16>` 表示一个 n-gram：先 `to_lowercase()`，再 `encode_utf16()`，之后的长度、切片、哈希都在 `u16` 序列上做。这套语料里非 ASCII 字符没有被 `toLowerCase` 改写，也没有非 BMP 码点，所以夹具上的结果完全一致；但一般 Unicode 大小写和代理对的等价性，我没有证明，也不建议直接外推。

### Float32Array 的每一步舍入

JS 的向量是 `Float32Array`。`vec[idx] += sign * weight` 的语义是：读出 f32，转成 double，加完，再舍入回 f32。如果 Rattle 里写成“先把 weight 转成 f32，再用 f32 加法”，最后一位就可能变。

我保留的是 JS 的语义：

```rattle
vec[idx] = ((vec[idx] as f64) + sign * *weight) as f32;
```

余弦和 BM25 用 f64，做加法的顺序也照原文，没有“顺便优化”。这也是为什么这次能做到 1e-6 输出精度下逐值相等，而不只是“排名差不多”。

### JS Map 的插入顺序会进入浮点结果

JS 的 `Map` 保持插入顺序。`embed` 按第一次出现顺序遍历 `tf` 的键，FNV 向量也按这个顺序累加。Rattle 的 `HashMap` 查找更快，但迭代顺序不是插入顺序——如果直接照翻，结果可能从最后一位开始不同。

我的做法是：用 `Vec` 记住首次出现的 gram 顺序，用 `HashMap` 只做计数和查找。实体词表同样用有序 `Vec`，因为它决定“每个点名实体先给谁加分、给谁保底”。凡是会影响结果的遍历，都不用无序集合的迭代。

另外，原比较器是“**未舍入**的分数降序，同分时 chunk.id 字典序”。因为输出会 `round` 到 6 位小数，黄金输出里出现了 132 对“舍入后同分”的相邻项，其中 2 对不是 id 升序——这是正常的：它们排序时用的原始分数不同。别拿显示出来的 6 位小数去当排序依据。

---

## 4. 9274 条 hit 全对：对拍是怎么做的

我没有直接把 JSON 塞进 Rattle（那会引入一个不必要的 JSON 解析器）。做法是：

1. 用原 Node 代码的 `buildChunks` 生成 552 个 chunk；
2. 导出一个简单的二进制输入：小端 u32 长度前缀 + UTF-8，依次是 552 个 chunk、56 条问题、k 列表 `[8, 50]`；
3. Rattle 版只负责读它、建索引、跑三个入口，然后输出 TSV：
   - 56 题 × 2 个 k × 3 个入口（search / BM25 / vector）＝ **336 组**；
   - 共 **9274 条 hit**。
4. 每条 hit 比较 10 个字段：id、5 个分值（按 `Math.round(x * 1e6)` 变成定点整数比较）、BM25/向量名次、两个布尔标记（是否点名实体、是否被实体加分）。

结果是：**0 个不同**，最大分值差 0；用 Rattle 的 `search@50` 重算 recall@5 和 MRR，也是 0.973684 / 0.761842。

这里不是只比“top-5 有没有命中”：顺序完全相同，名次和实体标记也相同。重复运行两次，TSV 的 SHA-256 都是 `6BAC7E1F…E6CC55`。另外写了一个不变量审计脚本，检查 336 组长度都不超过 k、id 全在 552 集合内、组内不重复、5 个分值全有限、rounded score 非升序——全部通过。

到这一步，看起来已经“迁移完成”了。

但 Rattle 的卖点不是“能跑”，是“能证明”。而当时我的 1000 行 Rattle 代码里，**一个 `ensures` 都没有**。`cargo-rattle prove` 仍然会给整程序一个 `Proved`，可那只是安全级的 verdict；`cargo-rattle status` 里 36 个函数全是 `no-contract`。它证明的是“没有未定义行为”，不是“它算得对”。

---

## 5. 契约从 0 到 5：一条长度事实的丢失与找回

### 5.1 第一条：让 `embed_tokens` 保证 512 维

我先挑了最简单的形状性质：`embed_tokens` 返回的向量长度一定是 512。

```rattle
fn embed_tokens(tokens: &[Gram], idf: &HashMap<Gram, f64>, binary_tf: bool) -> Vec<f32>
    ensures dimension { length result ≡ 512 }
{
    // ...
}
```

第一次 `prove` 失败得很干脆，只剩一个目标：`goal returns-clause-dimension`。原因是 Rattle 的循环初始不变量是 `⊤`（恒真，什么也没说）：checker 只知道循环体里发生了一堆向量操作，不知道循环结束后长度仍是 512。

把循环不变量补上：凡是可能改 `vec` 的循环（初始化、归一化、变长循环）都保持 `length now.vec ≡ 512`，再证明就过了。中间还碰到一个小坑：`⊤` 不在默认作用域里，要写 `from RattleGenerated.Prelude use ThisTarget, ⊤`。

这一条教会我：**Rattle 的失败通常会给出一个很短的目标；先看“它为什么不知道”，比堆代码有用。**

### 5.2 然后给 `search` 加 top-k 契约

接着给三个搜索入口加“返回不超过 k 条”的契约：

```rattle
fn search(&self, query: &str, k: usize) -> Vec<Hit>
    requires { k > 0 }
    ensures top_k { length result ≤ k }
```

`search_bm25` 和 `search_vector` 也各加了一条 `ensures top_k`。`requires { k > 0 }` 是必要的：原 JS 在 k=0 且点名实体时，会因为 `out.length >= k` 先 pop（空数组 pop 出 undefined）再 push，返回 1 条。这个奇怪的边界我没有复刻，golden 只用 k=8 和 50；`run` 遇到 k=0 直接跳过。**这是已知的行为差异，要写在报告里。**

第一次加完 top-k 契约又失败了。`search` 里有一串 `while` 和 `for` 循环：建候选、拷贝 top-k、给并列实体保底、找最佳块、转成 `Hit`……每个循环不变量默认都是 `⊤`。我给它们补了各自的不变量，核心是：

```text
loop-q:      length out ≡ q  ×  q ≤ k
loop-id:     length out ≤ k
loop-r:      length out ≤ k
loop-r-then-guaranteed:
             length hits + length r-iterator ≡ length out  ×  length out ≤ k
loop-q-2:    length hits ≡ q  ×  q ≤ k
```

这些不变量里的 `r-iterator` 是 Rattle 给 `for r in &out` 的剩余迭代器建模——它不是代码里的变量，但你可以在不变量里描述它。

补完以后，checker 只留下一个目标：

```text
goal loop-r-then-guaranteed-init, line 859
```

### 5.3 根因不在 `search`，在 `sort_fused`

这个 goal 的名字是 `-init`，不是 `-preserved`。它说的是：进入这个“把候选转成 Hit”的循环时，那条 `length hits + length r-iterator ≡ length out` 不变量就立不起来。

翻前面的代码，进入循环前对 `out` 做过一次：

```rattle
self.sort_fused(&mut out, true);
```

`sort_fused` 当时没有契约，只接收一个 `&mut Vec<Candidate>`。对调用者来说，一个没有 `ensures` 的函数可以对 `&mut` 向量做任何合法的事——push、pop、清空，虽然它实际只是 `sort_by`。于是排序调用之前知道的 `length out ≤ k`，调用之后不再“已知”。日志里会直接列出一串 `no longer known`，`out` 的长度事实就在里面。

修法不是改 `search` 的不变量，而是给被调用的函数补上它对调用者的承诺：

```rattle
fn sort_fused(&self, list: &mut Vec<Candidate>, use_rrf: bool)
    ensures keeps_len { length list.new ≡ length list.old }
{
    // ...
}
```

然后，`loop-r-then-guaranteed-init` 过了。

这是整个试点里最值得记的一次失败：**证明是模块化的。一个函数没有契约，不只是“它没被证明”，还意味着它的调用者必须假设最坏情况。** 想让调用者保留一个事实，必须由被调用函数在 `ensures` 里还回来。

### 5.4 最终状态

补完 `sort_fused` 之后，Linux CI 输出：

```text
Proved `retrieval_pilot` (5 steps, 16.1s)
5 proved, 0 proved up to assumptions, 0 unproved, 31 with no contract, 0 foreign
```

五条 proved 的契约是：

| 函数 | 契约 | 含义 |
|---|---|---|
| `embed_tokens` | `ensures dimension { length result ≡ 512 }` | 任何文本的嵌入都是 512 维 |
| `sort_fused` | `ensures keeps_len { length list.new ≡ length list.old }` | 排序不丢、不增候选 |
| `search` | `requires { k > 0 }`；`ensures top_k { length result ≤ k }` | 融合检索最多 k 条 |
| `search_bm25` | `ensures top_k { length result ≤ k }` | BM25 单通道最多 k 条 |
| `search_vector` | `ensures top_k { length result ≤ k }` | 向量单通道最多 k 条 |

基线（0 契约）也有一张 `Proved retrieval_pilot` 的 verdict：5 steps，20.1 秒，36 个 `no-contract`。它说明在 Rust 方言和标准库的契约之上，整程序通过了安全级检查。**但“安全级 Proved”和“功能满足你的承诺”之间，差的就是上面这 5 条。**

---

## 6. Windows 上到底能做什么，不能做什么

标题的另一半，就在这一节。

### 6.1 官方 Rattle 是 Linux 的；Windows 能跑的是 Foundation 的社区构建

- Anthropic 官方 Rattle 预览：只提供 x86-64 Linux，源码自举；上手文档写的最低内存是 16 GiB，完整 bootstrap 要 32 GiB、4–6 小时。
- Rattle Foundation 0.1.0-preview.2 的 Windows zip（51.4 MB）：可以 `build.cmd` 单文件，或 `cargo-rattle build/run` 包；**`cargo-rattle prove` 直接提示 `prove is for Linux only`**（Windows 上没有模型，什么都不证明），并退出 1。
- 证明包是 Linux tar（0.1.0-preview.2 是 297 MB 压缩、约 3 GB 解包），包含 `rattle`、`cargo-rattle`、`std/`、`prove/` 的 proof kit 与 `antt`。

所以我的工作流是：

> **Windows：编辑、`cargo-rattle build`、运行和对拍。**  
> **Linux：`cargo-rattle prove` 和 final verdict。**

最后是 GitHub Actions 的 `ubuntu-24.04` 上跑的，用 `workflow_dispatch` 手动触发。每个迭代包含下载包、sha256 校验、解包、`cargo-rattle prove`、上传 proof.log，一轮约 60 秒。证明的最终日志和每次失败的日志都在资料包里。

### 6.2 我试过的三条 Windows→Linux 路线

**WSL：最诱人，但没权限。**

这台 Windows 的 `Microsoft-Windows-Subsystem-Linux` 功能是关的，`wsl --install` 要管理员；把微软 WSL Appx 包用 `Add-AppxPackage` 做 per-user 安装，会报 `0x80073D28`（需要管理员）；WSL MSI 用 per-user 参数静默安装，又在写 `HKLM\...\Lxss` 时得到 1603/1406。直接运行从 msix 里解出来的 `wsl.exe`，报 `REGDB_E_CLASSNOTREG`。

结论：**没有管理员就换路线，别把它写成“技巧”。**

**QEMU + WHPX：可以到 shell，但环境成本高。**

我下了一个 portable QEMU 11.1.4，用 WHPX 加速，配 Ubuntu 24.04 minimal cloud image 和 cloud-init NoCloud-Net（通过 SMBIOS 传 `ds=nocloud-net;s=http://10.0.2.2:.../`），hostfwd 2222→22；cloud-init 注入了用户与 SSH key。公钥认证仍被拒，最后用 plink 的密码通道进了 shell。中途遇到的最有代表性的错误是：

```text
failed loading SDL3 library
```

portable 包里带的是 `sdl2.dll`，但 QEMU 的可执行文件要 SDL3。补上 SDL3 的 Windows x64 运行库之后，`qemu-system-x86_64.exe --version` 就能跑了；再用 `-accel whpx -machine pc -cpu max -display none` 成功起过虚拟机。

这条路最终没用来做证明：guest 通过 slirp 下 GitHub 的 311 MB 包，10 分钟只有 4 MB；换成宿主机下载也很慢。**如果要把 QEMU 写成教程，重点不是“能开机”，而是“别用一条很慢的 QEMU 用户态网络去下几百 MB 的工具链”。** 最后我把这一步交给 Actions——同一台 runner 的整个 job（下载、校验、解包、证明）约 60 秒。

**原生 Windows Foundation 包：真的最省事。**

没有管理员、没有 WSL、没有虚拟机，解压后用 `cargo-rattle build` 就能跑。我最终的 Rattle 可执行文件是 Windows 下由 `cargo-rattle build` 产出的；运行 5.7 秒左右就完成了 552 块索引 + 56 题 × 两个 k × 三个入口。

### 6.3 Windows 上的几个小坑

- **证明文件必须 LF。** 第一次 CI 就死在 `proofs/Lib.antt:1:66`：

  ```text
  error: carriage return (U+000D): use LF line endings
  ```

  原因是 Windows PowerShell 的 `Set-Content` 默认写了 CRLF。解决办法：用显式 LF 写，加 `.gitattributes` 把 `.rt/.antt/.json/.yml` 标成 `eol=lf`。这一条看着小，但在 Windows 写 Rattle 证明时几乎必踩。
- **`⊤` 不在默认作用域。** 要 `from RattleGenerated.Prelude use ThisTarget, ⊤`，否则不变量里一写就报错。
- **不是一个 .exe 就叫移植。** Foundation 的 Windows 包里的 `rattle.exe` 和 `rattle_host.dll` 是社区移植的成果，不是本试点的产物；且它的 `prove` 明确不支持 Windows。真正的“把 Rattle 的证明带到 Windows”需要 Windows 的形式化模型，这不是打包问题。
- **不要跨版本比较证明 verdict。** 官方 `3237c149` 和 Foundation 的 `af85f4ed…` 是不同编译器；我所有证明和数字都来自 Foundation 0.1.0-preview.2，文中都有版本号。

---

## 7. 没证到的部分，以及不该说的话

这次“得”很明确：9274 条 hit 全等、指标复现、5 条契约 proved；但“失”也要写清楚。

1. **分数有限没有证明。** 9274 条输出里 5 个分值全有限，这是测试结果；没有 `ensures { ...is_finite... }` 的定理。要证明，需要给 BM25 分母、`ln`、余弦求和分别建立浮点上界，不是一行注解能搞定。
2. **排序关系本身没有证明。** 没有把“按未舍入分数降序、同分按 id 升序”写成后置条件；`sort_fused` 只证了保长。证据是 336 组顺序与 Node 完全一致，以及两次运行同字节。
3. **“同输入同输出”没有定理。** 两次输出 SHA-256 相同、黄金逐值一致，但这仍是实测。
4. **“索引不越界”不等于“永不 panic”。** Rattle 的 Rust 方言会插运行时检查，整程序 `Proved` 给的是内存安全级别的结论；我没有用 `#[total]`，也没有证明所有输入下不 panic。
5. **只在固定的 552 块 / 56 题上对拍。** 没有验证空语料、异常输入、其它 k、非 BMP 码点、全部可选参数，也没有迁 chunk builder；官方编译器没复测。
6. **Rattle 自身是研究预览。** `Proved` 还依赖 checker、标准库和 proof kit 的信任假设；它不是“已被审计、可用于生产”的背书。

一句话：**这是一个证明形状性质的小实验，不是“替换生产检索引擎”的证明。**

---

## 8. 如果重来一次：给下一位的清单

1. **先冻结语料，再写代码。** 先确认 552 是哪份快照、hash 是什么；否则你的指标没法学。  
2. **先对拍，再写契约。** 功能级“全等”是后面证明的地基；不然你只是证明了另一个错误的程序满足自己的契约。  
3. **从最小的形状契约开始。** `length result ≡ 512` 这类看起来“太简单”的契约，会暴露循环不变量、导入、工具链的坑，学习成本最低。  
4. **给 `&mut` 被调用者写契约。** 只要丢了调用方要用的长度/排序事实，先检查是不是被调用函数没有 `ensures`。  
5. **把 `prove` 放 Linux。** Windows 上跑 `build/run`；不要在 WSL 管理员权限和 QEMU 网络上下注一整天。  
6. **锁定版本和 row 号。** Rattle 昨天和今天可能不是同一套标准库；`cargo-rattle --version`、commit、包 SHA 都写进日志。  
7. **不要把测试证据写成定理。** “没证明”不是丢人，“说成证明了”才是。

---

## 9. 复现资料

本次试点的完整资料包括：

- Rattle 移植源码：`rattle/src/main.rt`（Rust 方言；约 1000 行）
- 循环不变量：`rattle/proofs/Invariants.antt`
- 黄金对拍脚本：`tools/compare-golden.mjs`；对拍报告：本地 `fixtures/private/compare-report.json`（0 差异，不随公开仓库分发）
- 证明记录：`evidence/runs/51599113839/proof.log`（最终成功）、`evidence/runs/51598196326/proof.log`（`loop-r-then-guaranteed-init` 失败，正是第 5 节的起点）
- 基线：`evidence/runs/51596646311/proof.log`（0 契约、`Proved retrieval_pilot`）
- 结论与边界：`REPORT.md`

552 块正文是本地业务语料，不随公开复现包分发；公开的是问题集（56 题）、chunk id 清单、源码、脚本、证明日志和所有统计数字。读代码可以确认，关键不是把那 552 块贴出来，而是让每一步都能重复。

---

**版本记录（2026-12-24）**：Rattle Foundation `0.1.0-preview.2+af85f4ed9041`；Dw-LiveWorkbench commit `99dc648e…`。Rattle 仍在快速变化，数字和语法以这个版本及随附日志为准。

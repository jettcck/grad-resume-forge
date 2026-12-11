# 简历锻造炉 · GradResume Forge

[![CI](https://github.com/jettcck/grad-resume-forge/actions/workflows/ci.yml/badge.svg)](https://github.com/jettcck/grad-resume-forge/actions/workflows/ci.yml)
[![Release](https://github.com/jettcck/grad-resume-forge/actions/workflows/release.yml/badge.svg)](https://github.com/jettcck/grad-resume-forge/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-gold.svg)](./LICENSE)
[![English](https://img.shields.io/badge/README-English-blue.svg)](./README.md)

应届生**一键写简历 / 投简历**桌面端 App（全专业通用） —— 本地优先 · 去 AI 味引擎 · 规则 + LLM 混合 Agent。

## 🧠 Agent 工程（如果你在看这个项目招人）

产品只是载体，真正值得看的是底下这套**可控 Agent 运行时**。下面每一条都已实现、可跑、可测，不是设计稿。

| 层 | 它到底做了什么 | 位置 |
|---|---|---|
| **运行时** | 11 状态机 + 显式允许转移表，四项预算（步数 / token / 墙钟 / 工具调用），取消、回放、脱敏 trace | `packages/agent-core/src/runtime.ts` |
| **工具契约** | 运行时 JSON Schema 子集校验、单工具超时、幂等重试与调用预算。参数错返回**结构化错误**（`fix.path/expected/received`），模型有一次自修复机会；同一个错误连犯 3 次直接叫停 | `packages/agent-core/src/tools.ts` |
| **领域校验门** | 确定性门：数字必须保全、不许编造技能、不许套话。LLM 输出不过门就进不了档案 | `src/main/agent.ts` |
| **Prompt 版本化** | 提示词放 `prompts/*-v1.txt`（文件名即版本），运行记录与评测报告带 `promptVersion` + `temperature`，「改 prompt 有没有变好」能用数据回答 | `src/main/prompts.ts` |
| **评测（mock 层）** | 72 个脚本化用例 / 12 类场景（happy / lazy / injection / bad args / **参数自修复** / all-rejected），断言「失败次数**恰好**等于注入次数」，多一次少一次都算回归 | `evals/agent-bench.js` |
| **评测（真实模型）** | 4 个固定用例 × N 次重复打真实端点；报告记录温度、提示词/用例集 SHA-256、完整 commit、运行环境与 `reproducible` 判定；`--self-test` 用假服务验证评测台且永不写入真实报告 | `evals/agent-bench-llm.js` |
| **检索** | `retrieve_knowledge` 已接入 Agent，支持 no-retrieval / BM25 / 向量 / hybrid；向量端点不可用时明确降级。62 条分层评测集（关键词 / 同义改写 / 口语 / 多跳 / 语料外），报告 Hit@K、Recall@5、MRR、nDCG@5 与 bootstrap 置信区间，并用「语料外误召回率」反推分数阈值 | `src/main/retrieval.ts` + `packages/retrieval/src/index.ts` + `evals/retrieval-eval.js` |
| **Python 服务** | 可选的 FastAPI 服务，把改写与检索暴露成 HTTP 接口：httpx 异步调用 + 超时与有限重试、错误按类型映射 502/503/504、令牌桶限流、请求 ID 结构化日志、存活/就绪分离、含 Dockerfile | `services/python-api/` |

mock 层基线（`node evals/agent-bench.js` 可复现）：行为符合预期 **100%**、干净路径工具成功率 **100%**、数字保全率 **100%**、编造技能率 **0%**、参数自修复率 **100%**（14 次被拒 → 14 次改对）、业务完成率 **66.7%**、工具调用成功率 **86.2%**（失败是**故意注入**的用例，门本来就该拒）。

限制也写在明面上：单 Agent 循环 + critic（不是 multi-agent）、向量检索依赖本地 embedding 端点（无端点时 BM25 仍可用）、工具超时是 `Promise.race`（底层任务未必真停）。见 [`docs/agent-engineering.md`](./docs/agent-engineering.md)。

所有数字只有一个来源：[`benchmarks/baseline.json`](./benchmarks/baseline.json)；文档与它不一致时 `npm test` 会直接失败。

v1.15.4 修复默认腾讯地图瓦片 TMS Y 轴反转、Node URL 规范化 `::ffff:` 十六进制 IPv6 SSRF 绕过及 DNS 内网校验、深圳核心区被香港免偏包围盒误吞导致 GCJ-02 偏移、双指捏合对数缩放公式、空坐标误判 `(0,0)` 与切页/切号地图状态泄漏，并同步文档与版本基线。

v1.15.2 修复规则改写吞掉行首数字、同毫秒保存及系统时钟回拨造成档案版本碰撞、Agent 收尾失败仍记为完成的问题。Python 服务拒绝正负号翻转与异常模型响应；CI 补齐 Python 和真实桌面烟测，本地打包补齐检索模块与提示词。

v1.15.1 修复了账号切换期间的旧档案写入和迟到响应：改写校验、快照与保存由主进程同步提交，旧账号或另行保存后的旧版本会被拒收。云端取消与超时覆盖正文读取，应用内推理可取消并回传实际 token。数字校验保留正负号，核对已识别的指标归属，并接受“降至／缩减至”等同义表达。真实 IPC 回归 140 项通过；本次修复后真实模型评测未执行。

**用户经历检索与溯源已接入改写**：BM25 检索当前用户的原始档案，项目／实习按经历隔离；改写预览展示来源原文与摘要，应用时再次核对。第三步新固定四用例共 **48 次真实流水线对照**（rewrite-rules-v3）。qwen3:8b 的目标技能表达并附同项目来源，检索组 **8/9（88.9%）**，无检索组 **0/9**；qwen2.5:1.5b 两组均 **0/9**。校验门检查阿拉伯数字 token、明确的前后值与变化方向及已知技能别名；职责和更复杂的因果归属仍需人审。见 [完整报告](./docs/resume-evidence.md)，实现位于 `src/main/resume-evidence.ts`。第二步双模式结果保留为旧提示词和对应源码快照的历史基线，见 [第二步报告](./docs/real-model-eval.md)。

## 🧭 零门槛起步，AI 是可选增强

除**语义级改写**外的全部功能**不需要任何模型、密钥或配置**——装上就能用：

| 能力 | 需要模型？ |
|---|---|
| 档案编辑 · 简历导入 · 生成 · 导出 PDF | ❌ 不需要 —— 纯本地 |
| 去 AI 味体检与 0-100 评分 | ❌ 不需要 —— 确定性规则 |
| JD 精准匹配 | ❌ 不需要 —— 确定性规则 |
| 投递管理看板 | ❌ 不需要 |
| **简历版本**（一个岗位存一版，带该版针对的 JD 与评分，一键载入） | ❌ 不需要 |
| **面试准备**（按你的档案自动生成自我介绍 + 174 题题库 + 开放题模板） | ❌ 不需要 —— 本地生成 |
| **笔试中心**（本地出卷 · 自动判分 · 错题本 · 复习卷 · 学习计划 · 薄弱点趋势） | ❌ 不需要 —— 本地题库 |
| **编程题**（43 道算法题，本机独立子进程判题：限时/限输出/超时强杀，离网可用） | ❌ 不需要 |
| **数据自动轮转备份**（每次启动自动留一份，可在「关于」里一键恢复） | ❌ 不需要 |
| 求职小助手（内置知识库） | ❌ 不需要 —— 本地离线 |
| 按 JD 优化 | ❌ **零配置（规则）**不需要 · ✅ 只有想要语义级改写时才需要 |

按 JD 优化有四条通道，任选其一、随时切换（**你选的通道会被记住**：重启后仍然是你选的那条，不会因为探测到可用模型就自动切走）：

1. **零配置（规则）**（什么都不用装）—— 确定性引擎按 JD 改写条目：删套话、强化动词、保量化、按 JD 对齐技能表述。即时、离线、可复现，产出同样要过那道确定性校验门。它**做不到**像大模型那样按 JD 语义重组句子、生成全新表述——这是这条通道诚实的边界。
2. **应用内模型**（零配置，需下载一次）—— Qwen2.5-0.5B 经 WebGPU 在应用内运行。首次需下载 **约 270-281MB**，走国内镜像直连（权重 hf-mirror.com / 运行库 gh-proxy.com），**无需科学上网**，按显卡自动选适配档位、网络抖动自动断点续传，之后完全离线可用。需要较新的显卡（WebGPU）。
3. **你本机已有的本地服务** —— 应用会探测 `127.0.0.1` 上的 Ollama、LM Studio、llama.cpp server、vLLM、Jan、text-generation-webui、KoboldCpp、GPT4All，探测到就一键使用，**不需要你再装任何东西**。
4. **云端 API 密钥**（BYOK）—— DeepSeek / Kimi / 通义 / OpenAI 预设，密钥只存本机。

## ⬇️ 下载安装

直接点链接即可，永远是最新版，无需注册、无需密钥：

| 平台 | 下载 | 安装方式 |
|---|---|---|
| **Windows 10/11 (x64)** | **[⬇ grad-resume-forge-setup.exe](https://github.com/jettcck/grad-resume-forge/releases/latest/download/grad-resume-forge-setup.exe)** | 运行安装程序（NSIS），支持自动更新 |
| **Linux (x64)** | **[⬇ grad-resume-forge-x86_64.AppImage](https://github.com/jettcck/grad-resume-forge/releases/latest/download/grad-resume-forge-x86_64.AppImage)** | `chmod +x` 后直接运行，支持自动更新 |
| | **[⬇ grad-resume-forge-amd64.deb](https://github.com/jettcck/grad-resume-forge/releases/latest/download/grad-resume-forge-amd64.deb)** | `sudo apt install ./grad-resume-forge-amd64.deb`（装到 `/opt`，自动加菜单项）；手动更新 |
| **macOS** | — | 暂未提供 |

> 上面用的是 GitHub 的 `releases/latest/download/<文件名>` 形式，**换版本也不会失效**——产物文件名特意不含版本号。需要指定版本或校验值请看[全部 Releases](https://github.com/jettcck/grad-resume-forge/releases)。

Linux 两点提示：
- **AppImage 沙箱**：在限制非特权 user namespace 的发行版（如 Ubuntu 24.04+）上，Electron 的 AppImage 可能报 `SUID sandbox helper` / namespace 错误而拒绝启动。用 `./grad-resume-forge-x86_64.AppImage --no-sandbox` 运行，或为你的发行版开启非特权 user namespace。
- 想要菜单项就装 `.deb`；想要自动更新、不在系统里留东西就用 AppImage。

> 安装包未做代码签名：Windows 可能弹 SmartScreen「未知发布者」→ 点「更多信息 → 仍要运行」。

## ✨ 核心特性

- **一键导入旧简历**：选个 PDF / TXT，本地解析器（pdfjs + 教育部高校词表反查）自动填表，合并或替换由你选
- **去 AI 味引擎**：确定性规则层删套话、强化动词、保量化数据；体检评分器实时打分（0-100）
- **JD 精准匹配**：粘贴职位描述，按这份 JD 实际提到的技能逐项比对，命中 / 缺失 / 加分项一目了然
- **Agent 深度优化**：四通道任选——零配置规则引擎 / 应用内模型（约 270-281MB 首次下载后离线跑）/ 本机 Ollama 等本地服务 / 云端 API（DeepSeek / Kimi / 通义 / OpenAI，BYOK 密钥只存本机），按 JD 改写条目；每轮产出必须过**确定性校验门**（套话 / 丢数字 / 评分下降一律拒收重生成），档案不会越改越差
- **投递管理看板**：想投 → 已投递 → 面试中 → Offer，全流程跟踪 + 招聘平台直达
- **岗位池**：把想投的岗位先存进来统一管理（公司 / 岗位 / 城市·区 / 薪资 / 链接 / 备注），可一键转成投递记录、按状态与距离排序；支持从招聘平台页面**粘贴导入**（本机解析，不抓取）
- **笔试中心**：按岗位 JD 的知识点从**本地题库**出卷，答题 → 自动判分 → 错题本 → 复习卷 → 学习计划，并给出薄弱知识点的趋势；另有 **43 道编程题**在本机独立子进程内判题（限时、限输出、超时强杀进程树，无需联网）
- **简历版本**：一个岗位存一版。信息录入页右侧「简历版本」→ 存为新版本并命名（如「字节-后端」），它会把这版**针对的 JD** 与当时的**体检分 / JD 覆盖率**一起记住，方便横向比较哪版更贴岗位；下次同一岗位点「载入」一键回来。载入前会自动把当前档案备份到回炉快照，不会丢东西。
- **面试准备**：30 秒 / 60 秒自我介绍**按你自己的档案自动生成**（绝不编造你没写过的经历和数字），另配 174 题题库——按目标岗位方向筛过，每题给出「考察点 / 回答框架 / 常见坑」，讲经历类的问题还会自动指向**你简历里的哪一条**来答；再加网申开放题模板与面试最后的反问清单
- **本地优先**：数据全部保存在你本机（scrypt 加密），离线可用，无任何遥测
- **自动轮转备份**：每次启动自动留一份数据备份（最多 5 份，重复内容不占位），改坏了在「关于」里一键恢复——恢复前还会先把当前状态也存一份，点错了也回得去
- **自动更新**：electron-updater + GitHub Releases，新版本静默下载、重启安装

## 🏗️ 架构

```
Electron
├── 主进程
│   ├── resume-engine.ts    规则引擎：改写 / 体检评分 / JD 匹配（纯确定性，可测试）
│   ├── agent.ts            Agent 运行时：工具注册表 + 确定性校验门 + 重生成回路
│   ├── tile-proxy.ts       地图瓦片主进程代理（SSRF 防护 + 磁盘缓存）；LLM 适配位于 packages/llm-adapters
│   ├── resume-importer.ts  PDF/TXT 简历解析器（学校词表反查 + 分节归位）
│   └── store.ts            本地 JSON 存储（原子写 + 会话管理）
├── 渲染进程
│   ├── app.js              六页路由：信息录入 / 简历预览 / 岗位池 / 投递管理 / 笔试中心 / 面试准备
│   └── template.js         5 套简历模板（经典/极简/科技/商务/活力）
└── evals/                  双层评测：规则层 golden case（CI 门禁）+ LLM 层离线评测
```

**核心设计**：LLM 只负责生成，质量由规则层把关——
`LLM 改写 → 确定性校验门（套话/丢数字/超长/评分下降 → 拒收）→ 带原因重生成 → 人工逐条勾选审批`

## 🚀 快速开始

```bash
npm install
npm start          # 启动应用
npm test           # 全量测试（1,931 项断言 / 35 个脚本 + 规则层评测）
npm run eval       # 规则层 golden case 评测
npm run eval:llm   # LLM 层评测（需要本机 Ollama）
```

### 启用 Agent 深度优化

推荐 —— **应用内模型，零配置**：应用内 ⚙ 配置 → 「应用内模型」（默认已选）→ 点「下载模型到本机」（约 270-281MB，国内镜像直连、无需科学上网；按显卡自动选档、断点续传；之后离线运行）。需要 WebGPU。

或者：
- **本地**：[安装 Ollama](https://ollama.com) → `ollama pull qwen2.5:7b`（全程不出本机）
- **云端**：应用内 ⚙ 配置 → 云端 API → 选预设（DeepSeek / Kimi / 通义 / OpenAI）→ 填自己的 API 密钥

不配置也不影响其他功能，规则引擎始终可用。

### 打包发布

```bash
npm run dist        # 本地打包（release/ 下出 NSIS 安装包，显式 --publish never）
npm run dist:local  # 国内网络一键本地构建（详见下方）
npm run smoke:packaged # 启动 release/ 下的真实可执行文件做产物冒烟
npm run release     # 打包并发布到 GitHub Releases（需 GH_TOKEN）
```

正式发版走 CI：`npm version patch` → `git push --follow-tags` → 自动构建发布。
推送 `v*` tag 时 CI 会校验 tag 与 package.json 版本一致性、先跑全量测试再构建，**同时出 Windows 与 Linux 产物**（矩阵跑 `windows-latest` + `ubuntu-latest`，串行执行避免两个平台同时往同一个 Release 上传产生竞态）。

另有 `build.yml`（可手动触发，PR 也会跑）：只构建不发布，用于**打 tag 之前**验证打包配置。

本地构建：Windows 用 `npm run dist`，Linux 用 `npm run dist:linux`。
**Linux 目标无法在 Windows 上构建**——AppImage 需要符号链接特权、`.deb` 需要 `fpm`，两者都在 ubuntu runner 上正常（公开仓库免费）。

图标由 `npx electron scripts/make-icon.js --no-sandbox` 生成（`build/icon.png` + `build/icons/`）。
Linux 必须用多尺寸目录：单文件图标会让 electron-builder 把图标丢进 `hicolor/0x0/`（菜单里显示不出来）。

### 本地构建（国内网络环境）

GitHub 直连超时 / 镜像符号链接解压失败时：

```bash
npm run dist:local
```

一键完成：npmmirror 下载 winCodeSign（排除 darwin 符号链接目录重新打包）→
给 `app-builder-lib` 打运行时补丁（`scripts/apply-local-patches.js`，幂等）→
起本地二进制源（`scripts/local-bin-source.js`）→ 构建。产物与 CI 同源。
依赖重装后重跑本命令即可，无需手工操作。

### 推送（GitHub 直连不通时）

`github.com:443` 连不上时，**只给本仓库**挂本地代理：

```bash
git config http.proxy http://127.0.0.1:7890
```

刻意用仓库级而非 `--global`：代理没开时只坏这一个仓库，而不是所有仓库。

### 发版注意事项（补发旧 tag 前必读）

**GitHub 判定哪个 release 算「latest」看的是发布先后，不是版本号。**
`electron-updater` 读的是 `GET /releases/latest`——所以只要你在新版**之后**补发了旧 tag，指针就会**往回走**：老版本用户会被提示升级到那个旧版本，然后**永远收不到更新的版本**（卡住）。

- **按版本升序发布。** 确实要补发旧 tag 时，收尾必须让最新版重新成为「最近发布」的那一个。
- `make_latest` 这个 release 字段在这里**不管用**——实测给最新版设 `true`、给旧版设 `false`，指针纹丝不动。
- 真正有效的做法：**重新发布最新版**——`PATCH /repos/{owner}/{repo}/releases/{id}` 传 `{"draft":true}`，再传 `{"draft":false}`。资产不会丢，`published_at` 会刷新，它重新成为 latest。**不需要重传安装包。**
- **每次发版后的检查项：**
  1. `curl -s https://api.github.com/repos/OWNER/REPO/releases/latest` → `tag_name` 必须是你刚发的版本
  2. 拉取该 release 的 `latest.yml`，确认 `version:` 与之一致（这才是更新器真正读的文件）
  3. 若期间补发过旧 tag 且第 1 步不对，按上面的办法把指针修回来

## 📊 测试与评测

**1,931 项自动化断言**（35 个脚本）**+ 210 项界面断言**，push 即跑（CI 门禁）。所有数字的唯一来源是 [`benchmarks/baseline.json`](./benchmarks/baseline.json)，文档与它的偏差会让 `npm test` 直接失败。

| 套件 | 内容 | 命令 |
|---|---|---|
| 引擎自测 | 改写 / 体检 / 匹配 / 词边界回归 | `node test-engine.js` |
| 导入器自测 | 中文简历解析 / PDF 抽取 | `node test-importer.js` |
| Agent 自测 | 校验门 / 重生成 / 流式 / 收工检查 / 云端客户端（mock 全链路） | `node test-agent.js` |
| 渲染层应用改写 | 取消勾选必须保留原文（从 app.js 里切真实函数跑） | `node test-renderer-apply.js` |
| 端到端 | 注册 → 登录 → 存档 → 生成 → 投递 → 快照回炉 → 设置按账号隔离 | `node test-e2e.js` |
| 简历版本 | 存版 / 改名 / 载入 / 上限淘汰 | `node test-versions.js` |
| 数据备份 | 轮转 / 去重 / 保留上限 / 越界文件名拒绝 / 恢复前先快照 | `node test-backup.js` |
| 流式响应 | 无尾换行不丢最后一段 / 多字节跨分片不乱码 | `node test-stream.js` |
| 输入校验 | 体积上限 / 形状校验 / 循环引用 | `node test-validate.js` |
| 面试准备 | 自我介绍生成 / 题库覆盖 / 不编造数字 | `node test-interview.js` |
| 小助手 | 知识库命中 / 无匹配时的诚实回退 | `node test-assistant.js` |
| 更新器烟测 | publish 配置 / 镜像规则 | `node test-updater.js` |
| 契约自测 | 渲染层 ↔ preload ↔ 主进程 IPC ↔ 截图 mock 保持一致；会话授权与校验覆盖 | `node test-contract.js` |
| 零门槛守卫 | 应用内模型加载形态 / 国内镜像 / CSP / 文案口径 | `node test-embedded.js` |
| 密钥存储 | 明文不落盘 / 加解密往返 | `node test-secure-store.js` |
| Agent Runtime | 状态机 / 工具注册层（校验·超时·幂等重试·预算）/ 取消 / trace / 运行记录脱敏 / 回放 | `node test-runtime.js` |
| Agent 评测（mock 层） | 72 个任务用例 + 质量门禁（任务成功率·数字保全·编造技能·参数自修复） | `npm run eval:agent` |
| Agent 评测（真实模型） | 同一套用例打真实模型（需配置端点，不配则明确跳过） | `npm run eval:agent:llm` |
| 规则层评测 | 32 个 golden case 回归门禁 | `npm run eval` |
| LLM 层评测 | 真实模型双模式对比 | `npm run eval:llm` |
| 真实 IPC 冒烟 | 加载真主进程：未登录拒绝 / 防越权 / 密钥不回显（需 Electron） | `npm run smoke:ipc` |
| 单实例锁冒烟 | 真实双开：第二实例退出、已有窗口收到聚焦事件（需 Electron） | `npm run smoke:si` |
| PDF 导入冒烟 | 在 **Electron 的 Node 版本**下解析真实中文简历 PDF（专治「本地绿、打包炸」） | `npm run smoke:pdf` |
| 打包产物冒烟 | 检查 `app.asar` 关键文件，并在隔离用户目录启动真实可执行文件 | `npm run smoke:packaged` |
| NSIS 安装器冒烟 | 仅在一次性 Windows CI runner 上安装、启动并卸载安装包，避免污染开发机 | `npm run smoke:installer` |
| 界面截图管线 | 210 条 DOM 断言 + 截图（需 Electron） | `npm run smoke:ui` |

### 真实模型评测（2026-11-02）

**48 次真实运行**：后端 / 前端 / 算法 / 财务四份固定档案 × 3 次重复 × 两种模式 × 两种模型，温度固定 0.3。

| 模型 | 流水线成功率 | 自主 Agent 成功率 | 流水线 / 自主条目覆盖率 |
|---|---|---|---|
| qwen2.5:1.5b | 11/12（91.7%） | 0/12（0%） | 40% / 0% |
| qwen3:8b | 8/12（66.7%） | 3/12（25%） | 33.3% / 43.3% |

成功率按运行完成状态计数，条目覆盖率按通过校验的条目 ID 计数。最终接受的 **35 条**改写中，原文数字丢失 **0 条**，已标注缺失技能命中 **0 条**。
主要失败是工具协议与参数错误、关键步骤未完成、候选全部拒收；前端拒收还需人工核验技能门是否误拒。
1.5B 的简单工具探测能返回原生调用，完整任务却输出了文本形式的工具调用，结论仅适用于本任务配置。
数据来自 [`benchmarks/baseline.json`](./benchmarks/baseline.json) 的 `agent.modelComparison`；成功率区间、耗时、token、失败证据与源码快照见 [完整报告](./docs/real-model-eval.md)。

## ⚠️ 能力边界——本项目**不**声称做到的事

宁可把天花板写在前面，也不想让你自己撞上去：

| 方面 | 如实说明 |
|---|---|
| **「去 AI 味」是规则引擎，不是语言模型判风格** | 词库 + 改写规则：能稳定干掉**已知**套话（赋能/抓手/闭环/leverage/robust…）且绝不丢你的数字；但新造的 AI 腔、陌生说法可能漏过。确定性正是它的价值——可审计、可复现（`npm run eval`）。 |
| **词库是有限的** | 目前约 70 条硬套话 + 30 个英文 GPT 高频词，靠 golden case 持续扩。既是套话又是真实术语的词（对齐/沉淀/复盘/闭环/生态）**只提示、不自动删**——自动删会悄悄改弱你的原文。 |
| **有实义的形容词会保留** | 「建立了**良好的**客户关系」不该变成「建立了客户关系」。后接有实义中心词（客户关系/业绩/经验/渠道/数据…）的形容词一律保留，只删真空洞的（如「良好的沟通能力」）。 |
| **JD 匹配是词表 + 加权，不是语义理解** | 别名关键词匹配，并区分硬性要求（3 倍权重）与加分项（1 倍）——堆加分项关键词刷不上分。常见换说法已收进别名；若 JD 用完全不同的描述表达同一技能仍可能漏判，需要语义判断时请用「Agent 深度优化」贴同一份 JD。 |
| **匹配分不是录用概率** | 它衡量的是你对这一份 JD 的关键词覆盖度，是投递前的自检参考，不是拿到面试的概率。 |
| **自动备份只在启动时留一份，且只保 5 份** | 每次启动应用时，若数据相比上一份备份有变化就轮转出一份新的，最多保留 5 份（约合最近 5 次改动），可在「关于」里一键恢复。它防的是「改坏了想退回去」，**不是**完整的历史版本管理——重要节点请自己用「简历版本」存一版，或者点「打开备份文件夹」另存到别处。 |
| **粘贴导入** | 在招聘网站上复制岗位信息 → 粘进「投递管理 → 粘贴导入」，应用在**本机**解析出公司名 / 岗位 / 城市·区 / 薪资 / 链接，预览勾选后入库；识别到的地点会直接接上距离功能。**刻意不做抓取**：绕过反爬既有法律风险，也会连累你自己的求职账号，所以数据由你复制、解析只在本机发生，全程不联网。每个字段都标注了来源（原文 / 识别 / 推断），认不出就明说，不编造。详见 [docs/paste-import.md](docs/paste-import.md)。 |
| **投递地点与距离** | 记录投递时填一次「公司所在地」（从招聘平台上抄即可，如「北京·朝阳区」），应用就会算出它到出发地（你的学校 / 住处）的**直线距离**，按由近到远排序，并画一张相对位置图。默认**完全离线**：内置 344 个城市 + 2966 个区县的近似坐标，本地算大圆距离，不联网、不需要任何 API key。需要核对具体位置时可开启**在线地图**（默认关闭，默认用腾讯地图、备选高德——实测 OSM 在部分国内网络不可达）：瓦片由主进程代理取回，所以**不需要放宽 CSP**，渲染层也仍然在沙箱里；也可以直接在地图上点选，把出发地或某家公司定到精确坐标。注意这是**直线距离、不是通勤时间**；公司所在地需要你填一次——应用不会去抓取第三方招聘平台。详见 [docs/map-distance.md](docs/map-distance.md)。 |
| **安全边界（说清楚比藏着好）** | 数据接口的 userId 由主进程按登录会话推导，不接受渲染层传来的 id（防越权）；每个账号的 Agent 配置与云端密钥相互隔离；密钥不回显到界面进程，只回传「是否已保存」；本机没有可用的系统加密（safeStorage）时，界面会**明确提示密钥将明文保存**，请自行判断是否保存；导出 PDF 的离屏窗口关闭脚本执行；各处输入有体积上限。主窗口已开启**渲染进程沙箱**（`sandbox: true`，渲染层没有 Node），CSP 为 `script-src 'self' 'wasm-unsafe-eval'`（不再放行 `'unsafe-inline'` / `data:`，全站零内联脚本），并且**不允许离开自己的页面**：远端导航一律拦下、`window.open` 一律拒绝，http/https 链接转交系统浏览器打开。最后这条不是形式主义——preload 就挂在这个窗口上，一旦窗口被导航到远端站点，那个页面会直接继承全部 IPC 能力。这些都是**本地应用的边界**，不是服务器级安全模型——共用电脑请用系统账户隔离。 |
| **数据文件是单文件 JSON** | 写入是「先写临时文件再改名」的原子写，断电不会留下半截 JSON；文件带 `schemaVersion` 便于日后迁移。没有多进程写队列，但也不需要你操心双开：应用内置**单实例锁**——第二次启动只会把已有窗口带到前台，不会出现两个实例写同一个文件；轮转备份仍是断电与误操作的兜底。 |
| **平台与维护** | 目前 Windows x64 与 Linux x64（AppImage + deb），macOS 在计划内；单人维护。评测、文档与 CI 的存在就是为了把接手成本压低，而不是假装人多。 |
| **尚无大规模用户验证** | 早期项目、用户量小。公开数字是**可复现的评测结果**，不是用户证言或大规模 A/B 数据——功能宣传请按此口径理解。 |

## 📄 License

MIT

### Agent Runtime（第二/三/四阶段）

核心 Agent 已从 Electron 里抽出来，成为可单独测试、单独运行、可回放的模块：

```bash
npm run agent:run    -- --input case.json --mode rules        # 规则通道，不需要模型
npm run agent:eval                                            # 72 个用例 + 质量门禁
npm run agent:replay -- --run <runId>                         # 看某次运行的逐步 trace
```

设计取舍、状态机、预算与取消语义、脱敏规则、实测指标与「还没做的」都写在
[`docs/agent-runtime.md`](docs/agent-runtime.md)；第一阶段的审计结论在
[`docs/phase1-audit.md`](docs/phase1-audit.md)。

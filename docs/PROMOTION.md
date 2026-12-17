# TickPatch (`iot-tickpatch`) 开源推广实战手册

> 本文件位于 `docs/PROMOTION.md`（已在 `.gitignore` 中忽略，仅本地留用，不对外公开）。
> 仓库地址：`https://github.com/weimingweidata-crypto/iot-tickpatch`

---

## 1. 项目定位与宣传语（中英文 · 分场景）

### 主定位
- **中文**：面向研发与 IoT 团队的新一代开源「工单协同 + 可编排状态机 + 内置 AI Agent + 原生 MCP Server」一体化工作台
- **English**: An open-source, enterprise-grade issue tracker & project workspace built with FastAPI + React, featuring customizable per-type workflows, a built-in AI Agent, and a native Streamable HTTP MCP Server for Claude Code / Cursor.

### 差异化三板斧（为什么不是又一个 Todo List？）
1. **不是玩具，是真实研发与 IoT 联调复杂度**：支持父子多级项目树、3 层父子工单拆解、按工单类型（缺陷 Bug / 需求）独立编排全局唯一状态机、提出人关闭保护、企微 Outbox 异步可靠推送与卡片免登。
2. **AI 原生 + 双端协同（Web Agent + IDE MCP）**：既自带全员可配个人多模型 API Key 的 AI 协同助手（流式 SSE、Slash 指令、长期记忆、引用溯源、写操作二次确认），又内置 Streamable HTTP `/mcp` 端点，直接在 Claude Code / Cursor 里自然语言查单、建单、流转。
3. **工程教科书级 + 开箱即用**：后端 DDD 分层 + Async SQLAlchemy + Redis/SQLite KV 降级；前端零依赖自研「所见即所得富文本 + Markdown」编辑器（粘贴截图直传对象存储 + 永久短链代理）；默认零配置 SQLite 一键起，也可 Docker Compose 生产部署。

### 分场景宣传语
- **一句话短标语（GitHub / 朋友圈）**：把 Jira 的流程能力、Linear 的极速体验、AI Agent 和 Claude Code MCP 装进一个可自托管的开源工单工作台。
- **技术社区标题（掘金 / V2EX）**：开源一套我们团队真正在用的企业级工单协同平台：FastAPI + React + 可编排状态机 + 内置 AI 助手 + 原生 MCP（直连 Claude Code）
- **海外社区标题（Show HN / Reddit）**：Show HN: TickPatch – Open-source issue tracker with built-in AI Agent and native MCP server for Claude Code

---

## 2. 仓库优化清单（决定进仓 8 秒内的 Star 转化率）

- [x] **GitHub Topics（20 个精准关键词）**：已通过 API 配置完成（`mcp`, `mcp-server`, `ai-agent`, `claude-code`, `fastapi`, `react`, `issue-tracker`, `workflow-engine`, `ddd` 等）
- [x] **高质量 README + 全模块脱敏截图**：13 张 1440×900 高清截图 + Mermaid 系统架构图 + 一键启动说明
- [x] **开启 GitHub Discussions**：已开启，用于技术问答与路线图讨论
- [x] **发布 `v0.1.0` Release（附完整 CHANGELOG）**：已发布
- [x] **创建 3 个 `good first issue`**：已创建（CSV 导出、英文 README、富文本快捷键），降低外部贡献门槛
- [x] **Social Preview 分享卡片**：已生成 1280×640 封面图 `assets/social-preview.png`，可在 GitHub `Settings -> General -> Social preview` 一键上传，微信/X/掘金转发卡片点击率可提升 2~3 倍
- [x] **核心功能 Demo GIF**：已生成 `assets/demo.gif`（2.2 MB，7 大核心模块动态轮播）并嵌入 `README.md` 首屏
- [ ] **Gitee / AtomGit 镜像**：在 Gitee 控制台点击「新建仓库 -> 从 GitHub 导入」输入 `https://github.com/weimingweidata-crypto/iot-tickpatch.git` 一键同步国内镜像

---

## 3. 八大平台发布文案模板（可直接复制使用）

### 平台 1：掘金（深度技术长文，核心流量池）

**标题**：开源一套我们团队真正在用的 AI 原生工单协同平台：FastAPI + React + 状态机 + MCP 直连 Claude Code

**正文框架**：
> 很多研发团队（尤其是做软硬件/IoT 联调的团队）都面临一个痛点：Jira 太重配不动，飞书多维表格又缺研发状态机和甘特图，而现在大家每天都在 Claude Code / Cursor 里写代码，切回网页填工单非常割裂。
>
> 所以我们把团队内部打磨的工单协同系统 **TickPatch** 彻底脱敏后开源了：
> 👉 GitHub：https://github.com/weimingweidata-crypto/iot-tickpatch
>
> **核心亮点（配 README 中的截图 + Mermaid 架构图）：**
> 1. **按类型可编排状态机**：缺陷（Bug）与需求（如需求待定义→方案待确认→实现中→需上车实测→已完成）各自独立编排全局唯一状态。
> 2. **零依赖自研富文本/Markdown 编辑器**：粘贴截图直接上传对象存储并即时展示（所见即所得），通过 `/api/attachments/tos/{key}` 永久短链彻底解决预签名 1 小时过期裂图问题。
> 3. **内置 AI 协同助手（Agent Loop）**：全员可配自己的国内外模型 API Key（Fernet 加密），支持流式 SSE、Slash 指令、长期跨会话记忆、联网搜索、引用溯源，以及最关键的——**写操作人工二次确认**。
> 4. **原生 MCP Server**：一行 `claude mcp add --transport http` 接入 Claude Code，写完代码直接让 AI 帮你更新工单状态。
> 5. **开箱即用**：默认零配置内嵌 SQLite + KV 缓存，不用装 PG/Redis 也能 1 分钟跑起来。
>
> 仓库已整理好 `good first issue`，欢迎 Star、提 Issue 或交流架构设计！

**避坑点**：掘金审核严格，文末放 GitHub 链接即可，不要放二维码或微信号。

---

### 平台 2：V2EX（`/go/share` 节点，极客口碑）

**标题**：开源了一个带原生 MCP Server 和内置 AI Agent 的轻量工单协同平台（FastAPI + React）

**正文**：
> 团队日常做研发 + IoT 联调，嫌 Jira 太重、开源工单又大多停留在 CRUD 阶段，于是自己撸了一套带 AI 协同和 MCP 协议的工单工作台，今天脱敏开源出来：
>
> GitHub：https://github.com/weimingweidata-crypto/iot-tickpatch
>
> 几个自己觉得做得比较顺手的地方：
> - **原生 Streamable HTTP MCP (`/mcp`)**：可以直接挂到 Claude Code / Cursor，在终端里查单、拆子单、流转状态。
> - **AI 助手写操作二次确认**：只读工具自动执行并带引用溯源，涉及建单/改状态等写操作自动挂起 `PENDING_CONFIRM` 等人点确认，避免模型幻觉乱改数据。
> - **零依赖所见即所得富文本**：底层存纯 Markdown，前端支持截图直接 `Cmd+V` 贴图展示，不依赖重型编辑器包。
> - **零配置可跑**：默认 SQLite + 内嵌 KV 表，生产可无缝切 PostgreSQL + Redis + 火山云 TOS。
>
> 欢迎各位大佬拍砖，也提了几个 `good first issue`，如果觉得有用求个 Star~

**避坑点**：V2EX 忌讳营销腔，真诚聊工程取舍（如为什么用 Outbox、为什么做写操作二次确认），发完后 2 小时内及时回复评论。

---

### 平台 3：知乎（回答式引流）

**目标问题**：
- 「有哪些好用的开源项目管理系统 / 工单系统推荐？」
- 「MCP（Model Context Protocol）有哪些真正落地的生产级开源项目？」
- 「FastAPI + React 有哪些适合学习的企业级全栈开源项目？」

**回答结构**：先客观对比 Jira / Linear / Plane / 自研轻量方案的适用场景 → 引出「研发+AI IDE 时代需要 MCP 原生工单系统」的观点 → 展示 TickPatch 架构图与 3 张核心截图（工单列表、AI 助手、甘特图） → 文末自然附上 GitHub 地址。

---

### 平台 4：Hacker News（Show HN）

**Title**：
`Show HN: TickPatch – Open-source issue tracker with AI Agent and native MCP server`

**URL**：
`https://github.com/weimingweidata-crypto/iot-tickpatch`

**首评（发帖后 1 分钟内自己发第一条评论）**：
> Hi HN! I built TickPatch for our software + IoT engineering team because we wanted something lighter than Jira, with customizable per-type workflows (bugs vs. hardware/firmware requirements), and first-class AI IDE integration.
>
> A few technical details you might find interesting:
> - **Native Streamable HTTP MCP Server (`/mcp`)**: Connect directly from Claude Code / Cursor so you can query backlog, split subtasks, or transition issues without leaving your terminal.
> - **Human-in-the-loop AI Agent**: Read tools run automatically with structured source citations; write tools pause in a `PENDING_CONFIRM` state until the user explicitly approves. Users bring their own OpenAI-compatible or Anthropic API keys (encrypted at rest via Fernet).
> - **Zero-dependency WYSIWYG + Markdown editor**: Stores pure Markdown in the DB while rendering pasted screenshots inline immediately.
> - **Zero-config local run**: Defaults to embedded SQLite + KV fallback; scales to PostgreSQL + Redis + object storage via `.env`.
>
> Built with FastAPI (DDD layered), React 18, TypeScript, and Tailwind. Would love feedback on the architecture and MCP tool design!

**避坑点**：HN 黄金发帖时间为北京时间 **21:30 ~ 23:00**（美东早 9:30 ~ 11:00）；切勿刷票，HN 会降权。

---

### 平台 5：Reddit（`r/selfhosted`, `r/FastAPI`, `r/ClaudeAI`, `r/opensource`）

- `r/ClaudeAI` 侧重 **Claude Code MCP 直连工单系统**；
- `r/FastAPI` 侧重 **DDD 分层 + Async SQLAlchemy + SSE Agent Loop + Outbox Worker**；
- `r/selfhosted` 侧重 **Docker Compose 自托管 + SQLite 零依赖轻量替代 Jira**。

---

### 平台 6：dev.to / Medium

**标题**：`Building an AI-Native Issue Tracker with FastAPI, React, and Streamable HTTP MCP`
将掘金长文翻译为英文，贴入 Mermaid 架构图与 `assets/screenshots/` 截图，带标签 `#fastapi #react #mcp #opensource`。

---

### 平台 7：Gitee / OSCHINA（开源中国）

1. 在 Gitee 从 GitHub 一键导入镜像仓库。
2. 在开源中国「软件投递」提交收录，标签选 `项目管理`、`工单系统`、`AI Agent`、`MCP`。

---

### 平台 8：微信朋友圈 / 技术交流群短文案

> 把我们团队打磨的工单协同工作台开源了 🚀
>
> **TickPatch**：FastAPI + React 18 + 可编排状态机 + 甘特图 + 统计看板 + 内置 AI 协同助手 + 原生 MCP（一行命令直连 Claude Code 查单/建单）。
> 默认零配置 SQLite，1 分钟本地跑起来，也支持 PG/Redis/Docker 生产部署。
>
> 项目地址：https://github.com/weimingweidata-crypto/iot-tickpatch
> 欢迎点个 Star 支持一下 ⭐，也欢迎提 Issue 交流！

---

## 4. Launch 发布日历（错峰放大 Star 曲线）

| 时间 | 动作 | 目标 |
| :--- | :--- | :--- |
| **D0 上午 10:00** | 掘金首发深度长文 + 微信朋友圈/技术群转发 | 拿到第一波 30~80 种子 Star |
| **D0 晚上 20:30** | V2EX `/go/share` 发帖 + 积极回复技术讨论 | 极客群体传播，冲当日热门 |
| **D1 晚上 22:00** | Hacker News（Show HN）+ 首评 | 触达海外开发者流量 |
| **D2 ~ D3** | Reddit（`r/ClaudeAI`, `r/FastAPI`, `r/selfhosted`）分日发布 | 精准垂直社区持续转化 |
| **D4 ~ D5** | 知乎 3 个高浏览问题回答 + 开源中国收录 + dev.to 英文文 | 长尾搜索流量沉淀 |
| **D7** | 汇总首周反馈，合并首批社区 PR，发布 `v0.1.1` / `v0.2.0` | 形成活跃开源项目正循环 |

<div align="center">

# TickPatch · 极简企业级工单协同工作台

**面向研发与 IoT 团队的新一代「工单协同 + 可编排状态机 + 内置 AI Agent + 原生 MCP」一体化开源平台**

[![Python](https://img.shields.io/badge/Python-3.11+-3776AB?style=flat-square&logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115+-009688?style=flat-square&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![TailwindCSS](https://img.shields.io/badge/Tailwind_CSS-3.4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![MCP](https://img.shields.io/badge/MCP-Streamable_HTTP-6366F1?style=flat-square)](https://modelcontextprotocol.io/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white)](https://www.docker.com/)

[核心特性](#-核心特性) · [界面预览](#-全模块界面预览) · [系统架构](#-系统架构) · [快速开始](#-快速开始) · [MCP 接入](#-mcp-协议接入) · [目录结构](#-项目目录结构)

<br />

<img src="assets/demo.gif" alt="TickPatch 核心功能 24 秒快速预览" width="100%" />
<p><sub>▲ TickPatch 核心工作台动态巡览（工单协同 · 所见即所得富文本 · 项目树 · 甘特图 · 统计看板 · AI 协同助手 · 状态机编排）</sub></p>

</div>

---

## 📖 项目简介

**TickPatch（极简管理系统）** 是一套面向软件研发、硬件联调与 IoT 业务团队打造的企业级工单与项目协同平台。系统采用 **DDD 分层架构**，在提供极速响应的项目树、工单流转、甘特图排期、多维统计与审计能力的同时，深度融合了 **企业级 AI 协同助手** 与 **原生 MCP（Model Context Protocol）服务端**，让研发团队既能在 Web 工作台高效协作，也能直接在 Claude Code、Cursor 等 AI IDE 中用自然语言查询、拆解和流转工单。

---

## ✨ 核心特性

| 能力域 | 核心亮点 |
| :--- | :--- |
| **多级项目管理** | 支持父子多级项目组织树、版本标签、项目主负责人与成员精细化隔离；创建默认归属创建人，最新项目优先呈现。 |
| **高密度工单协同** | 支持缺陷（Bug）/ 需求多类型工单、父子工单拆解、快捷视角（全部 / 我的待办 / 待认领池 / 已逾期 / 仅根工单）、列表内联改状态与快捷指派。 |
| **所见即所得富文本** | 零依赖自研富文本/Markdown 双模编辑器，支持 `⌘V / Ctrl+V` 粘贴与拖拽截图直传对象存储（火山云 TOS / 本地降级），通过永久短链代理防止签名过期，点击支持灯箱放大。 |
| **可编排状态机** | 按工单类型（缺陷 / 需求）独立编排全局唯一状态节点、颜色与分类，支持提出人关闭校验与自由流转，满足研发与硬件上车实测等复杂流程。 |
| **甘特图与统计看板** | 可视化排期甘特图与逾期预警；多维统计看板（状态分布、类型分布、优先级分布、成员负载），支持点击下钻直达工单列表。 |
| **内置 AI 协同助手** | 个人级多模型 API Key 配置（支持国内外 OpenAI 兼容与 Anthropic 协议，Fernet 加密存储）、流式 SSE 输出、Slash 快捷指令、长期跨会话记忆、联网搜索、文件问答、语音输入、工具调用引用溯源及**写操作人工二次确认**。 |
| **原生 MCP Server** | 内置 Streamable HTTP MCP 端点（`/mcp`），支持 Claude Code / Cursor 等客户端无缝挂载，在 IDE 内直接查单、建单与流转。 |
| **企业微信消息闭环** | 基于事务 Outbox 模式可靠投递企微任务卡片，支持卡片免登直达工单详情、通知开关按需触发与自动防限频节流。 |
| **安全与可观测性** | Redis 滑动续期会话（含数据库 KV 兜底降级）、超级管理员 RBAC 权限管理、全平台操作审计日志。 |

---

## 🖼 全模块界面预览

### 一、核心工作台视图

#### 1. 项目管理
支持多级父子项目组织树、卡片视图、项目成员管理、版本号标记与按时间/关键词快速检索。

<img src="assets/screenshots/01-projects.png" alt="项目管理" width="100%" />

#### 2. 工单列表 & 所见即所得富文本新建
高密度列表与卡片双视图，支持多条件精细筛选、状态与经办人内联快捷修改；新建/编辑工单内置所见即所得富文本编辑器，支持一键填充专业模板与截图粘贴直传。

<table>
  <tr>
    <td width="50%">
      <img src="assets/screenshots/02-issues.png" alt="工单列表" />
      <p align="center"><sub>工单列表（快捷视角 + 精细筛选 + 父子单）</sub></p>
    </td>
    <td width="50%">
      <img src="assets/screenshots/02b-issue-editor.png" alt="富文本新建工单" />
      <p align="center"><sub>新增工单（所见即所得富文本 + 一键模板 + TOS 截图）</sub></p>
    </td>
  </tr>
</table>

#### 3. 排期甘特图 & 多维统计看板
甘特图直观呈现各项目/工单起止排期与逾期状态；统计看板实时汇总状态、类型、优先级与成员负载分布，支持点击柱条下钻定位工单。

<table>
  <tr>
    <td width="50%">
      <img src="assets/screenshots/03-gantt.png" alt="甘特图" />
      <p align="center"><sub>甘特图排期与逾期预警</sub></p>
    </td>
    <td width="50%">
      <img src="assets/screenshots/04-stats.png" alt="统计看板" />
      <p align="center"><sub>多维统计看板（自动过滤零值项 + 点击下钻）</sub></p>
    </td>
  </tr>
</table>

#### 4. 内置 AI 协同助手
直连工单系统工具与知识库，支持每位成员独立配置自己的国内外大模型 API Key，具备流式对话、Slash 快捷指令、长期记忆、联网搜索、附件问答与受控写操作确认。

<img src="assets/screenshots/06-ai-assistant.png" alt="AI 协同助手" width="100%" />

#### 5. 操作审计记录 & 新手操作指导
全链路记录项目、工单、人员与配置的增删改与状态流转；内置图文版新手指导与 MCP 接入文档，降低团队上手成本。

<table>
  <tr>
    <td width="50%">
      <img src="assets/screenshots/05-audit.png" alt="操作记录" />
      <p align="center"><sub>全平台操作审计日志</sub></p>
    </td>
    <td width="50%">
      <img src="assets/screenshots/07-guide.png" alt="新手操作指导" />
      <p align="center"><sub>内置新手操作指导与 MCP 指南</sub></p>
    </td>
  </tr>
</table>

---

### 二、系统配置管理（超级管理员）

<details open>
<summary><b>展开 / 收起配置管理与登录页截图（人员管理、标签管理、状态编排、权限管理、登录页）</b></summary>

<br />

<table>
  <tr>
    <td width="50%">
      <img src="assets/screenshots/08-members.png" alt="人员管理" />
      <p align="center"><sub>人员管理（组织架构同步与账号状态）</sub></p>
    </td>
    <td width="50%">
      <img src="assets/screenshots/09-tags.png" alt="标签管理" />
      <p align="center"><sub>工种与业务标签分组管理</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="assets/screenshots/10-workflows.png" alt="状态管理" />
      <p align="center"><sub>按工单类型自定义编排全局唯一状态机</sub></p>
    </td>
    <td width="50%">
      <img src="assets/screenshots/11-permissions.png" alt="权限管理" />
      <p align="center"><sub>超级管理员与角色权限配置</sub></p>
    </td>
  </tr>
</table>

<div align="center">
  <img src="assets/screenshots/00-login.png" alt="登录页" width="85%" />
  <p><sub>统一身份登录页（支持企业微信卡片免登）</sub></p>
</div>

</details>

---

## 🏗 系统架构

```mermaid
flowchart TB
    subgraph Client["客户端接入层"]
        Web["Web 工作台<br/>React 18 + TypeScript + Tailwind"]
        IDE["AI IDE / CLI<br/>Claude Code / Cursor (MCP)"]
        WeCom["企业微信<br/>任务卡片 / 回调指令"]
    end

    subgraph Backend["FastAPI 后端服务 (DDD 分层)"]
        API["REST API & SSE<br/>/api/*"]
        MCP["MCP Server<br/>/mcp (Streamable HTTP)"]
        AppSvc["Application Services<br/>Project / Issue / Workflow / Stats / Auth"]
        AILoop["AI Agent Loop<br/>工具调度 · 预算护栏 · 二次确认 · 长期记忆"]
        Worker["Background Workers<br/>Outbox 企微推送 · 自动关单 · 员工同步"]
        Domain["Domain Layer<br/>实体 · 状态机规则 · 权限策略"]
    end

    subgraph Infra["基础设施与外部集成"]
        DB[("PostgreSQL / SQLite<br/>SQLAlchemy Async + Alembic")]
        Redis[("Redis<br/>滑动续期 Session / KV 降级")]
        TOS["对象存储<br/>火山云 TOS / 本地存储"]
        LLM["多模型网关<br/>OpenAI 兼容 / Anthropic"]
        Hermes["消息通知服务<br/>企微卡片推送"]
    end

    Web -->|HTTP / SSE| API
    IDE -->|Streamable HTTP| MCP
    WeCom -->|Webhook / 免登| API

    API --> AppSvc
    API --> AILoop
    MCP --> AppSvc
    AppSvc --> Domain
    AILoop --> AppSvc
    AILoop --> LLM
    Worker --> DB
    Worker --> Hermes

    AppSvc --> DB
    AppSvc --> Redis
    AppSvc --> TOS
```

---

## 🛠 技术栈

| 层级 | 技术选型 |
| :--- | :--- |
| **前端** | React 18 · TypeScript 5 · Vite 6 · Tailwind CSS 3 · Zustand · 自研零依赖富文本/Markdown 编辑器 |
| **后端** | Python 3.11+ · FastAPI · Uvicorn · SQLAlchemy 2.0 (Async) · Pydantic v2 · Alembic |
| **AI & MCP** | `mcp` (Streamable HTTP) · 多模型兼容网关（OpenAI / Anthropic）· Fernet 密钥加密 · 知识库检索 |
| **存储与缓存** | PostgreSQL (`asyncpg`) / SQLite (`aiosqlite`) · Redis（支持 DB KV 自动降级）· 火山云 TOS |
| **部署与运维** | Docker · Docker Compose · Nginx 反向代理 · Kafka / PlumeLog 结构化日志 |

---

## 🚀 快速开始

### 环境要求

- **Python** >= 3.11
- **Node.js** >= 18（推荐 20 LTS）
- **数据库**：PostgreSQL 14+（本地开发也支持零配置 SQLite）
- **缓存**（可选）：Redis 6+（未配置时自动降级为数据库 KV 存储）

### 方式一：本地开发启动

#### 1. 克隆项目并配置环境变量

```bash
git clone <your-github-repo-url>
cd iot-tickpatch
cp .env.example .env
```

根据实际情况修改 `.env` 中的数据库连接与集成配置（未配置外部集成时系统自动安全降级运行）：

```bash
# 生成 AI API Key 加密主密钥（可选，使用 AI 助手时建议配置）
python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

#### 2. 安装后端与前端依赖

```bash
# 后端依赖
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"

# 前端依赖
cd ../frontend
npm install
```

#### 3. 一键启动前后端服务

```bash
# 回到项目根目录
cd ..
bash restart_all.sh
```

启动完成后访问：
- **Web 工作台**：`http://localhost:5173`
- **后端 API 文档（Swagger）**：`http://localhost:8000/docs`

### 方式二：Docker Compose 部署

```bash
# 1. 构建前端静态资源
cd frontend && npm install && npm run build && cd ..

# 2. 启动后端与 Nginx 容器
docker compose up -d --build
```

---

## ⚙️ 核心环境变量说明

完整模板请参考 [.env.example](.env.example)，**切勿将真实密钥提交至 Git 仓库**：

| 变量名 | 说明 | 必填 |
| :--- | :--- | :--- |
| `DATABASE_URL` | 异步数据库连接串（支持 `postgresql+asyncpg://` 或 `sqlite+aiosqlite://`） | 是 |
| `CACHE_BACKEND` | 缓存后端（`redis` 或 `memory`） | 否 |
| `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` | Redis 连接信息（用于滑动续期登录态缓存） | 否 |
| `FRONTEND_BASE_URL` | 前端访问地址（用于企微通知卡片跳转链接） | 否 |
| `TOS_ENDPOINT` / `TOS_BUCKET` / `TOS_ACCESS_KEY` / `TOS_SECRET_KEY` | 火山云对象存储 TOS 凭据（不配置时自动降级本地存储） | 否 |
| `AI_SECRET_KEY` | Fernet 主密钥，用于加密持久化用户的模型 API Key | 否 |
| `MCP_ISSUER` / `MCP_JWT_SIGNING_KEY` | MCP Server OAuth / JWT 签发配置 | 否 |
| `HERMES_API_URL` / `HERMES_API_TOKEN` | 企业微信通知网关配置 | 否 |

---

## 🔌 MCP 协议接入

TickPatch 内置原生 Streamable HTTP MCP Server，可直接接入 **Claude Code** 等 AI 编程工具，实现在终端/IDE 中直接查单、建单、排期分析与流转：

```bash
claude mcp add --transport http --scope user ticket-patch https://<your-domain>/mcp
```

接入后即可直接对话使用，例如：
- *"帮我查询我名下所有未闭环的 P0/P1 工单"*
- *"在车联网平台项目下新建一个缺陷工单，记录蓝牙断连重连失败问题"*
- *"分析当前项目的延期风险并按优先级汇总"*

---

## 📂 项目目录结构

```text
iot-tickpatch/
├── assets/
│   └── screenshots/          # README 展示截图
├── backend/
│   ├── app/
│   │   ├── adapters/         # 外部适配层（火山云 TOS、企微推送、员工同步）
│   │   ├── ai/               # AI 协同助手（Agent Loop、工具箱、知识检索、长期记忆、多模型网关）
│   │   ├── api/              # FastAPI 路由与依赖注入
│   │   ├── application/      # 应用服务层（项目、工单、状态机、统计、认证）
│   │   ├── domain/           # 领域模型与核心业务规则
│   │   ├── infrastructure/   # ORM、DB、Redis/KV 降级缓存、Outbox 后台 Worker
│   │   └── mcp/              # 原生 MCP Server（Streamable HTTP）
│   ├── tests/                # 单元测试与集成测试
│   └── pyproject.toml
├── frontend/
│   ├── src/
│   │   ├── api/              # 统一 API 客户端与鉴权封装
│   │   ├── components/       # 公共组件（MarkdownEditor、IssueFormModal、IssueDetailDrawer 等）
│   │   ├── pages/            # 各业务菜单页面（项目管理、工单列表、甘特图、统计、AI 助手、配置管理等）
│   │   └── utils/            # 状态机元数据与通用工具
│   └── package.json
├── nginx/                    # 生产环境 Nginx 反向代理配置
├── docker-compose.yml        # 容器化编排配置
├── restart_all.sh            # 本地开发一键重启脚本
├── .env.example              # 环境变量配置模板
└── README.md
```

---

## 🤝 参与贡献

欢迎通过 Issue 或 Pull Request 参与项目共建：

1. Fork 本仓库并创建特性分支（`git checkout -b feat/your-feature`）
2. 提交清晰的 Commit 信息（`git commit -m "feat: add awesome feature"`）
3. 推送分支并提交 Pull Request（`git push origin feat/your-feature`）

---

## 📄 开源协议

本项目仅供学习与企业内部研发协同使用，开源协议请按仓库根目录 `LICENSE` 文件为准。

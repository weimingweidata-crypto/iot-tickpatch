# TickPatch V2 全栈技术架构与从 0 到 N 开发指南（AI Coding 驱动版）

> **文档定位**：本文档是 **TickPatch 工单协同工作台 V2** 的唯一端到端工程实施蓝本，专为人类工程师与 AI 编程助手（Claude Code、Codex、Cursor、Antigravity 等）设计，可直接用于指导项目从 **0 → 1 → 2 → N** 的全栈搭建与迭代。
> **参考优先级与融合原则**：
> 1. **产品交互、前端视图与全量业务细节（最高优先级）**：优先对齐交互式原型 [`docs/bugtrack_lite_bug.html`](bugtrack_lite_bug.html)（含 7 大工作台视图、自定义状态节点编排、全局标签与分组、全平台操作审计、甘特图、多维统计看板、乐观锁冲突提示、统一选人器等）。
> 2. **服务端架构、三端同源与企业集成**：充分融合 [`docs/架构设计_001_领域模型与总体设计.html`](架构设计_001_领域模型与总体设计.html)（FastAPI + PostgreSQL + React + MCP Server 模块化单体、Transactional Outbox、员工目录同步与降级、OAuth 2.1 + 极简2号、Hermes 机器人入站）。
> 3. **编码与分层红线**：严格遵守 [`doc/DDD_软件开发与AI编码规范.md`](./DDD_软件开发与AI编码规范.md)（洁净分层、依赖向内、领域纯化、严禁在入站层直连 ORM 或在 Service 中堆砌无边界 `if-else`）。

---

## 0. AI Coding 执行总则（LLM 必读）

任何 AI 编程助手在基于本文档生成代码前，**MUST** 遵守以下 6 条工程铁律：

1. **先读阶段目标，再写代码**：严格按照第 8 章的 `Phase 0 → Phase 1 → Phase 2 → Phase 3` 顺序推进；每个 Phase 必须通过该阶段的 **验收门禁（Acceptance Gate）** 后再进入下一阶段。
2. **依赖严格向内（洁净分层）**：
   - `domain/` **只允许依赖 Python 标准库**（`dataclasses`, `enum`, `typing`, `datetime`, `hashlib`, `uuid` 等），严禁导入 `fastapi`、`sqlalchemy`、`httpx`、`pydantic` 或任何网络/数据库包。
   - `api/`、`mcp/`、`adapters/inbound/` 仅做协议解析、鉴权上下文提取、Schema 校验与错误码映射，严禁直连 DB Session 或手写 SQL。
3. **三端同源收敛**：Web (`/api/*`)、AI 客户端 (`/mcp`)、企微机器人 (`/hermes/v1/*`) 必须调用同一套 `application/` 用例服务与 `domain/` 聚合根规则。
4. **并发与幂等不变量**：所有工单写操作必须校验乐观锁 `If-Match: <rowVersion>`（后端执行 `WHERE id = :id AND row_version = :expected`），并支持 `Idempotency-Key` 幂等重放。
5. **安全红线**：
   - MCP 工具注册表**物理禁止**暴露关闭工单能力（`close_issue` 不存在），应用层二次拦截 `channel == MCP and target == CLOSED`。
   - 外部凭据全部通过服务端环境变量注入，严禁硬编码或透传至前端/日志/仓库。
6. **测试先行与自验证**：每个领域不变量（状态机、防环与深度 ≤3、拦截式联动、原子认领互斥、权限矩阵）必须有脱离 DB 的纯单测。

---

## 1. 系统全景与核心技术栈

### 1.1 一句话架构
以**「接口即产品、三端同源收敛」**为核心原则：Web 工作台（React SPA）、AI 客户端（Claude Code / Codex 经内置 Streamable HTTP MCP Server `/mcp`）、企微机器人「极简2号」（`/hermes/v1/*`）三个入口共用同一套 FastAPI 应用编排层与纯 Python 领域层；工单聚合、自定义流程、标签、审计、员工快照、Outbox 通知与幂等记录统一落盘 PostgreSQL；单机 Docker Compose 即可承载内网团队全量协同。

### 1.2 技术栈选型

| 层级 | 技术选型 | 说明 |
| :--- | :--- | :--- |
| **前端工作台** | React 18 + TypeScript + Vite + Tailwind CSS | 对齐 `bugtrack_lite_bug.html` 极简工作台视觉与交互 |
| **后端应用** | Python 3.11+ + FastAPI + Uvicorn (Async) | 单进程异步承载 HTTP/MCP 与 3 个 `asyncio` 后台 Worker |
| **MCP 协议层** | 官方 `mcp` Python SDK (`FastMCP`, `stateless_http=True`) | 原生挂载 `/mcp` Streamable HTTP + OAuth 2.1 + PKCE |
| **数据库与迁移** | PostgreSQL 16 + SQLAlchemy 2.0 (Async/`asyncpg`) + Alembic | JSONB 存工作流/标签/附件/审计载荷，行锁与咨询锁保障多副本安全 |
| **外部集成** | `httpx.AsyncClient` | 员工目录服务（只读同步）、Hermes 推送网关、极简2号 OAuth |
| **容器部署** | Docker Compose (`nginx:443` + `backend:8000` + `postgres:5432`) | 零 Redis、零外部 MQ 运维负担 |

### 1.3 五大架构核心原则

1. **三端同源**：Web、MCP、企微机器人只是三种协议壳，共享同一套权限矩阵、状态机、乐观锁与审计。
2. **领域纯化集中**：状态机、自定义节点流转、父子防环（≤3 层）、拦截式联动、原子认领全部收敛在 `domain/`，可毫秒级单测。
3. **Transactional Outbox**：工单变更与 `notification` 台账同事务落库，异步 Worker 退避重试 ≤5 次，外部故障绝不拖垮主流程。
4. **只读快照 + 优雅降级**：员工目录每 10 分钟同步至本地 `employee` 表，检索毫秒级响应；外部不可达时返回快照并附 `X-Directory-Stale: true`。
5. **高并发互斥与可重试**：`row_version` 乐观锁防覆盖、`FOR UPDATE` 原子认领防抢单冲突、`Idempotency-Key` 防 Agent 重试产生脏数据。

---

## 2. 工程目录结构（目标蓝图）

```text
iot-tickpatch/
├── docker-compose.yml                 # nginx + backend + postgres
├── .env.example                       # 服务端环境变量模板（不含真实凭据）
├── nginx/
│   └── default.conf                   # 反代 /api, /mcp, /hermes 与 SPA 静态资源
├── backend/
│   ├── pyproject.toml                 # 依赖与 ruff/pytest 配置
│   ├── alembic.ini
│   ├── alembic/versions/              # 数据库迁移脚本
│   ├── app/
│   │   ├── main.py                    # FastAPI 入口、lifespan（托管 mcp.session_manager & workers）
│   │   ├── config.py                  # Pydantic Settings 环境变量配置
│   │   ├── domain/                    # 【纯 Python 标准库】核心领域层
│   │   │   ├── common.py              # ActorContext, Channel, DomainError, 可行动错误码
│   │   │   ├── issue.py               # Issue 聚合根、Assignment、状态流转、认领、防环与拦截
│   │   │   ├── workflow.py            # WorkflowNode、自定义状态节点校验、分类与自动挂人
│   │   │   ├── project.py             # Project 聚合根、编号序列、成员与负责人
│   │   │   ├── member.py              # Employee 快照值对象、MemberProfile、权限矩阵
│   │   │   ├── tag.py                 # Tag & TagGroup 领域规则
│   │   │   ├── audit.py               # TicketEvent & PlatformAuditLog 模型
│   │   │   └── notification.py        # NotificationPolicy（计算收件人、跳过原因）
│   │   ├── application/               # 应用编排层（事务边界、幂等、调用领域）
│   │   │   ├── ports.py               # Repository & External Client 抽象接口（Protocol）
│   │   │   ├── idempotency.py         # Idempotency-Key 预检与响应重放
│   │   │   ├── issue_svc.py           # 建单、详情、更新、认领、流转、评论、挂靠/移出、批量分发
│   │   │   ├── project_svc.py         # 项目 CRUD、成员关联、状态节点编排
│   │   │   ├── member_svc.py          # 人员管理（角色/标签/MCP开关）、目录查询与手动刷新
│   │   │   ├── tag_svc.py             # 全局标签与分组 CRUD、排序、引用统计
│   │   │   ├── analytics_svc.py       # 甘特图数据、统计看板聚合（含原子/根单口径）、操作记录查询
│   │   │   ├── notify_svc.py          # Outbox 通知台账查询与管理员手动重发
│   │   │   ├── meta_svc.py            # 自描述元数据（状态枚举、流程配置、权限矩阵）
│   │   │   └── config_svc.py          # 全局配置（autoCloseDays、MCP 限流与批量上限）
│   │   ├── api/                       # REST 入站协议层 (/api/*)
│   │   │   ├── deps.py                # ActorContext 解析、错误处理器（统一错误体）
│   │   │   ├── schemas/               # Pydantic Request/Response 模型
│   │   │   └── routers/               # issues, projects, members, tags, analytics, audit, notifications, meta, config, health
│   │   ├── mcp/                       # MCP Server 入站层 (/mcp)
│   │   │   ├── server.py              # FastMCP 实例、Tools(8) & Resources(2) 注册
│   │   │   ├── oauth21.py             # OAuth 2.1 + PKCE + /.well-known/* 元数据 + 极简2号对接
│   │   │   └── rate_limit.py          # 基于 employee_id 的内存滑动窗口限流
│   │   ├── adapters/
│   │   │   ├── inbound/
│   │   │   │   └── hermes_command.py  # 企微机器人入站 (/hermes/v1/query, /hermes/v1/action)
│   │   │   └── outbound/
│   │   │       ├── employee_client.py # 员工系统只读同步 HTTP 客户端
│   │   │       ├── hermes_pusher.py   # Hermes 通知卡片推送客户端
│   │   │       └── jixing2_oauth.py   # 极简2号登录授权客户端
│   │   └── infrastructure/            # 持久化与后台任务
│   │       ├── db.py                  # AsyncEngine & SessionLocal
│   │       ├── orm/                   # SQLAlchemy ORM Models & Repositories 实现
│   │       ├── logging.py             # 结构化 JSON 日志 + 凭据自动脱敏 Filter
│   │       └── workers/
│   │           ├── outbox_worker.py   # 每 2 秒轮询 PENDING/FAILED 通知并退避重试
│   │           ├── employee_sync.py   # 每 10 分钟 pg_try_advisory_lock 游标全量同步
│   │           └── autoclose_worker.py# 超时自动关闭扫描任务
│   └── tests/
│       ├── domain/                    # 纯 Python 领域单测（无 DB）
│       ├── api/                       # REST API 集成测试
│       ├── mcp/                       # MCP Tools & OAuth & 限流测试
│       └── integration/               # 并发认领、乐观锁、Outbox、自动关闭端到端测试
└── frontend/
    ├── package.json
    ├── vite.config.ts
    └── src/
        ├── api/                       # Typed API Client（统一附带 X-Operator-Id, If-Match, Idempotency-Key）
        ├── types/                     # 领域类型定义（Issue, Project, WorkflowNode, Member, Tag, AuditLog）
        ├── stores/                    # 全局 UI 状态与当前操作人上下文
        ├── components/
        │   ├── layout/                # 侧边栏（视图切换、项目切换、当前操作人切换）、顶部导航
        │   ├── picker/                # 统一选人器（项目缩圈 → 标签胶囊 → 搜全员 → 项目负责人 + 最近常选）
        │   ├── workflow/              # 状态节点编排器（增删/重命名/选色/分类/排序/节点挂人）
        │   ├── issue/                 # 工单表格行（树形展开）、新建/编辑弹窗、详情抽屉、挂靠弹窗、批量分发弹窗
        │   └── common/                # 冲突提示弹窗 (409)、Toast、悬浮 Tooltip、图片轮播
        └── pages/
            ├── IssueListPage.tsx      # 视图1：工单列表（快捷视角 + 精细筛选 + 超时自动关闭设置）
            ├── GanttPage.tsx          # 视图2：甘特图（树形/项目/经办人分组 + 日/周视图 + 临期/逾期图例）
            ├── StatsPage.tsx          # 视图3：统计看板（KPI + 趋势 + 6维分布 + 人员统计表 + 下钻）
            ├── AuditLogPage.tsx       # 视图4：操作记录（全平台审计检索）
            ├── ProjectsPage.tsx       # 视图5：项目管理（卡片 + 详情抽屉 + 流程编排）
            ├── MembersPage.tsx        # 视图6：人员管理（组织只读同步 + 角色 + 标签 + 离职高亮）
            └── TagsPage.tsx           # 视图7：标签管理（分组过滤 + 引用统计 + 排序）
```

---

## 3. 核心领域模型与业务规则（融合 V2 原型与 DDD）

### 3.1 六大核心领域概念

1. **人员与本地档案（`Employee` & `MemberProfile`）**
   - `Employee`（只读快照）：`id` (`emp-001` / `u1`)、`employeeNo`、`name`、`loginName`、`department`、`title`、`avatarBg`、`joinedAt`、`status` (`active | inactive`)、`wecomReady`、`syncedAt`。
   - `MemberProfile`（本地扩展）：`employeeId`、`role`（`前端开发 | 后端开发 | 嵌入式开发 | 测试工程师 | 技术负责人 | 产品经理 | UI 设计师 | 运维工程师 | 项目经理`）、`tagIds`（最多 8 个全局标签）、`mcpEnabled`（默认 `true`，管理员可一键停用）。
   - **离职联动**：员工 `status` 变为 `inactive` 后，选人器默认隐藏、新指派返 `410 EMPLOYEE_INACTIVE`、Outbox 通知自动 `SKIPPED`、MCP 访问立即返 `403 MCP_ACCESS_REVOKED`；名下未关闭工单保留，并在「人员管理」高亮提示管理员改派。

2. **全局标签与分组（`Tag` & `TagGroup`）**
   - 全局扁平注册表，支持按分组（`研发技能`、`端侧领域`、`质量保障`、`角色管理` 及自定义新增分组）管理。
   - 标签可同时挂载到**人员**与**项目**；`name` 全局唯一；支持排序（`sort`）；删除标签时展示人员/项目引用数提示，删除后**保留历史快照或安全清理引用，不影响历史工单记录**。

3. **项目与状态节点编排（`Project` & `WorkflowNode`）**
   - `Project`：`id`、`code`（2-6 位大写字母/数字，创建后不可修改，作为工单编号前缀如 `APP-101`）、`name`、`description`、`color`、`issueSeq`（自增序列）、`memberIds`、`interfaceUserId`（项目负责人）、`tagIds`、`workflow`（状态节点数组）。
   - **状态节点编排（对齐 `bugtrack_lite_bug.html` 增强设计）**：
     - 内置 4 个基础状态：`OPEN`（待处理, `TODO`）、`IN_PROGRESS`（处理中, `IN_PROGRESS`）、`RESOLVED`（已解决, `DONE`）、`CLOSED`（已关闭, `DONE`）。
     - **自由扩展**：项目支持自定义新增状态节点（如 `待办`、`需求评审`、`待测试`、`已恢复`、`待验收`、`已发布`），每个节点包含：
       ```json
       {
         "status": "OPEN | IN_PROGRESS | RESOLVED | CLOSED | CUSTOM_<UUID>",
         "label": "处理中",
         "color": "slate | blue | indigo | violet | amber | orange | emerald | rose | zinc",
         "category": "TODO | IN_PROGRESS | DONE",
         "isBuiltIn": true,
         "enabled": true,
         "userIds": ["emp-001", "emp-002"],
         "primaryId": "emp-001"
       }
       ```
     - **编排约束**：`OPEN` 恒在首位且 `enabled=true` 不可禁用；支持拖拽/上下移动排序；支持节点挂人（至少选 1 人时自动指定 `primaryId` 主负责人）；流转至已挂人节点时**自动替换或分派对应在职处理人**并入队通知。

4. **工单聚合根（`Issue`）**
   - 核心字段：`id`、`key`（如 `APP-101`）、`projectId`（主项目，创建多项目时为首个项目或为每个选中项目生成/关联，子工单强制继承父工单 `projectId`）、`parentIssueId`（自引用外键，可空）、`type`（`BUG | REQUIREMENT | TASK | SUGGESTION`）、`title`、`description`、`status`、`priority`（`P0 | P1 | P2 | P3`）、`severity`（`BLOCKER | CRITICAL | NORMAL | MINOR`）、`env`（`PROD | PRE | TEST | DEV`）、`versionTag`、`startDate`、`dueDate`、`reporterId`、`notifyEnabled`（默认 `true`）、`resolutionNote`、`artifactLinks`（`[{label, url}]`）、`images`（最多 5 张图片附件）、`resolvedAt`、`rowVersion`（乐观锁，初始 1，每次写操作 `+1`）。
   - 经办人组（`Assignment`）：支持多人协同，**有经办人时有且仅有一个 `isPrimary = true`**，其余为协同人。
   - **聚合不变量**：
     1. 工单不可物理删除（所有历史永久可追溯）。
     2. 父子树同项目、无环、最大深度 `MAX_TREE_DEPTH = 3`。
     3. 每个 `TicketEvent` 强制记录 `sourceChannel` (`WEB | WECOM_BOT | MCP`) 与 `clientName`。

5. **审计与时间轴（`TicketEvent` & `PlatformAuditLog`）**
   - `TicketEvent`（工单级时间轴）：`CREATED | CLAIMED | ASSIGNED | STATUS_CHANGED | COMMENTED | ATTACHED | DETACHED | UPDATED`，记录操作人、渠道、客户端名、时间戳、摘要、详情及 `isAuto`（系统自动关闭标记）。
   - `PlatformAuditLog`（平台级操作记录）：覆盖 `ISSUE | PROJECT | TAG | CONFIG` 模块的所有 `CREATE | UPDATE | DELETE` 操作，供「操作记录」视图检索。

6. **通知台账与策略（`Notification` & `NotificationPolicy`）**
   - 工单创建、指派/改派、认领、状态流转（如标记已解决通知报告人）、超时自动关闭时，由 `NotificationPolicy` 计算收件人并同事务写入 `notification` 表（当 `issue.notifyEnabled == false` 或接收人无企微/已离职时，直接写入 `SKIPPED` 并记录原因）。

### 3.2 原子组合、状态机与拦截式联动

1. **原子组合（`attach_to` / `create_subticket`）**：
   - 校验条件：`child.id != parent.id` ∧ `child.projectId == parent.projectId` ∧ `parent.status not in ('RESOLVED', 'CLOSED')` ∧ `parent not in descendants(child)` ∧ `depth(parent) + subtree_height(child) <= 3`。
   - 违反时分别返回 `400 CYCLE_DETECTED`、`400 DEPTH_EXCEEDED`、`400 PARENT_CLOSED`、`400 PROJECT_MISMATCH`。

2. **状态流转 5 步校验流水线（前一步失败即短路）**：
   1. **路径合法性**：检查是否属于项目已启用节点的下一步（`getNextWorkflowTargets`）或自定义流转允许的任意已启用节点（`getCustomWorkflowTargets`），否则 `400 INVALID_TRANSITION`。
   2. **节点启停校验**：目标节点 `enabled == true`，否则 `403 NODE_DISABLED`。
   3. **角色与渠道权限矩阵校验**：
      - 进入 `CLOSED` 或退回入口节点 `OPEN`：**管理员（`技术负责人 | 项目经理`）∨ 报告人 ∨ 节点配置人员**；且 **MCP 渠道严禁流转至 `CLOSED`**（`403 FORBIDDEN_MCP_CLOSE`）。
      - 其余推进（如 `IN_PROGRESS`、`RESOLVED` 或自定义节点）：**经办人 ∨ 当前/目标节点配置人员 ∨ 报告人 ∨ 管理员**。
      - 无权返回 `403 FORBIDDEN_TRANSITION`。
   4. **拦截式父子联动（Q1=A）**：若目标状态属于 `DONE` 类或为 `RESOLVED` / `CLOSED`，查询直接未关闭子工单 `openChildrenKeys`；若非空，**阻断流转**并返回 `409 PARENT_BLOCKED_BY_CHILDREN`（附未关闭子单号列表及建议）。
   5. **解决说明必填校验**：流转至 `RESOLVED`（或标记解决动作）时 `resolutionNote` 非空，否则 `400 RESOLUTION_NOTE_REQUIRED`；自定义跳步流转时需填流转备注。

3. **原子认领（`claim`）**：
   - 前置条件：`issue.status == 'OPEN'` ∧ `len(issue.assignees) == 0` ∧ `actor in project.memberIds`。
   - 数据库行锁 `SELECT ... FOR UPDATE` 抢占；若已被认领立即返 `409 ALREADY_CLAIMED`；成功则设为唯一主负责人，若 `IN_PROGRESS` 节点启用则自动流转至 `IN_PROGRESS`。

---

## 4. PostgreSQL 物理表结构设计

所有表使用 `utf8mb4` / PostgreSQL UTF-8，主键采用 `BIGSERIAL` 或业务字符串 ID，时间统一 `TIMESTAMPTZ`。

| 表名 | 核心字段与约束 | 关键索引 |
| :--- | :--- | :--- |
| **`project`** | `id VARCHAR(32) PK`, `code VARCHAR(6) UNIQUE NOT NULL`, `name VARCHAR(64) NOT NULL`, `description TEXT`, `color VARCHAR(32)`, `issue_seq INT DEFAULT 100`, `member_ids JSONB DEFAULT '[]'`, `interface_user_id VARCHAR(64)`, `tag_ids JSONB DEFAULT '[]'`, `workflow JSONB NOT NULL`, `row_version INT DEFAULT 1`, `created_at TIMESTAMPTZ` | `UNIQUE(code)` |
| **`issue`** | `id BIGSERIAL PK`, `key VARCHAR(32) UNIQUE NOT NULL`, `project_id VARCHAR(32) FK(project.id)`, `parent_issue_id BIGINT FK(issue.id) NULL`, `type VARCHAR(20)`, `title VARCHAR(255) NOT NULL`, `description TEXT`, `status VARCHAR(64) NOT NULL`, `priority VARCHAR(8)`, `severity VARCHAR(16)`, `env VARCHAR(16)`, `version_tag VARCHAR(64)`, `start_date DATE`, `due_date DATE`, `reporter_id VARCHAR(64) NOT NULL`, `notify_enabled BOOLEAN DEFAULT TRUE`, `resolution_note TEXT DEFAULT ''`, `artifact_links JSONB DEFAULT '[]'`, `images JSONB DEFAULT '[]'`, `resolved_at TIMESTAMPTZ NULL`, `row_version INT DEFAULT 1`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ` | `UNIQUE(key)`, `(project_id, status)`, `(parent_issue_id)`, `(due_date)` |
| **`assignment`** | `issue_id BIGINT FK(issue.id)`, `employee_id VARCHAR(64)`, `is_primary BOOLEAN NOT NULL DEFAULT FALSE`, `PRIMARY KEY(issue_id, employee_id)` | `(employee_id)`, `UNIQUE(issue_id) WHERE is_primary = TRUE` |
| **`ticket_event`** | `id BIGSERIAL PK`, `issue_id BIGINT FK(issue.id)`, `event_type VARCHAR(32)`, `operator_id VARCHAR(64)`, `source_channel VARCHAR(16)` (`WEB\|WECOM_BOT\|MCP`), `client_name VARCHAR(64)`, `is_auto BOOLEAN DEFAULT FALSE`, `summary TEXT`, `detail TEXT`, `payload JSONB DEFAULT '{}'`, `created_at TIMESTAMPTZ` | `(issue_id, created_at DESC)`, `(source_channel, operator_id, created_at)` |
| **`employee`** | `id VARCHAR(64) PK`, `employee_no VARCHAR(32)`, `name VARCHAR(64) NOT NULL`, `username VARCHAR(64) UNIQUE`, `department VARCHAR(128)`, `title VARCHAR(64)`, `avatar_bg VARCHAR(32)`, `status VARCHAR(16) DEFAULT 'active'`, `wecom_ready BOOLEAN DEFAULT FALSE`, `joined_at DATE`, `synced_at TIMESTAMPTZ` | `(status)`, GIN trigram on `(name, username, department)` |
| **`member_profile`** | `employee_id VARCHAR(64) PK FK(employee.id)`, `role VARCHAR(64) NOT NULL`, `tag_ids JSONB DEFAULT '[]'`, `mcp_enabled BOOLEAN DEFAULT TRUE`, `row_version INT DEFAULT 1` | `(role)`, `(mcp_enabled)` |
| **`tag_group`** | `name VARCHAR(64) PK`, `sort INT DEFAULT 0`, `created_at TIMESTAMPTZ` | `(sort)` |
| **`tag`** | `id VARCHAR(32) PK`, `name VARCHAR(64) UNIQUE NOT NULL`, `group_name VARCHAR(64) FK(tag_group.name)`, `color INT DEFAULT 0`, `sort INT DEFAULT 0`, `created_at TIMESTAMPTZ` | `UNIQUE(name)`, `(group_name, sort)` |
| **`platform_audit_log`** | `id VARCHAR(64) PK`, `operator_id VARCHAR(64)`, `action VARCHAR(16)` (`CREATE\|UPDATE\|DELETE`), `module VARCHAR(16)` (`ISSUE\|PROJECT\|TAG\|CONFIG`), `target_key VARCHAR(64)`, `target_name VARCHAR(255)`, `summary TEXT`, `target_issue_id BIGINT NULL`, `created_at TIMESTAMPTZ` | `(created_at DESC)`, `(module, action, operator_id)` |
| **`notification`** | `id BIGSERIAL PK`, `event_id BIGINT FK(ticket_event.id)`, `issue_id BIGINT FK(issue.id)`, `recipient_id VARCHAR(64)`, `kind VARCHAR(32)`, `status VARCHAR(16)` (`PENDING\|SENT\|FAILED\|SKIPPED`), `idempotency_key VARCHAR(64) UNIQUE`, `attempts INT DEFAULT 0`, `next_retry_at TIMESTAMPTZ`, `external_request_id VARCHAR(128)`, `last_error TEXT`, `created_at TIMESTAMPTZ` | `UNIQUE(event_id, recipient_id)`, `INDEX(next_retry_at) WHERE status IN ('PENDING','FAILED')` |
| **`mcp_session`** | `id UUID PK`, `employee_id VARCHAR(64) FK(employee.id)`, `client_name VARCHAR(64)`, `refresh_token_hash VARCHAR(128) UNIQUE`, `expires_at TIMESTAMPTZ`, `revoked_at TIMESTAMPTZ NULL`, `last_used_at TIMESTAMPTZ` | `(employee_id)`, `UNIQUE(refresh_token_hash)` |
| **`idempotency_record`** | `actor_id VARCHAR(64)`, `idempotency_key VARCHAR(128)`, `request_hash VARCHAR(64) NOT NULL`, `status_code INT NOT NULL`, `response_body JSONB NOT NULL`, `expires_at TIMESTAMPTZ NOT NULL`, `PRIMARY KEY(actor_id, idempotency_key)` | `(expires_at)` |
| **`command_action_log`** | `idempotency_key VARCHAR(128) PK`, `actor VARCHAR(64)`, `action VARCHAR(32)`, `target_id VARCHAR(64)`, `before_json JSONB`, `after_json JSONB`, `request_id VARCHAR(64)`, `created_at TIMESTAMPTZ` | `(created_at)` |
| **`sync_state` & `app_config`** | `sync_state`: `key PK, cursor, last_success_at, last_error, consecutive_failures`<br>`app_config`: `key PK, value_json JSONB`（存 `autoCloseDays=3`, `mcpRateLimitPerMin=60`, `mcpMaxBatchSize=50`） | PK |

---

## 5. 三端接口契约设计

### 5.1 统一协议规范与可行动错误体

- **请求头**：
  - 身份：`X-Operator-Id: emp-001`（Web 内网过渡态 / 或登录态 Cookie），MCP 走 `Authorization: Bearer <jwt>`。
  - 乐观锁：`If-Match: <rowVersion>`（所有更新、流转、指派、挂靠必带）。
  - 幂等：`Idempotency-Key: <uuid>`（Web 可选，MCP 写工具必填）。
- **响应头**：员工接口缓存过期时附 `X-Directory-Stale: true`。
- **统一可行动错误体（人机友好）**：
  ```json
  {
    "error": {
      "code": "PARENT_BLOCKED_BY_CHILDREN",
      "message": "存在未关闭的原子工单，无法流转为已解决",
      "detail": { "openChildrenKeys": ["APP-105", "APP-106"] },
      "suggestion": "请先完成并关闭 APP-105、APP-106 后再重试",
      "requestId": "req_9f8a2c1d"
    }
  }
  ```
- **核心错误码**：
  `400 CYCLE_DETECTED / DEPTH_EXCEEDED / PARENT_CLOSED / RESOLUTION_NOTE_REQUIRED / INVALID_TRANSITION` ·
  `403 FORBIDDEN_SUBTASK / FORBIDDEN_TRANSITION / FORBIDDEN_ASSIGN / NODE_DISABLED / FORBIDDEN_MCP_CLOSE / MCP_ACCESS_REVOKED` ·
  `409 CONFLICT / ALREADY_CLAIMED / PARENT_BLOCKED_BY_CHILDREN / IDEMPOTENCY_KEY_REUSED` ·
  `410 EMPLOYEE_INACTIVE` · `429 RATE_LIMITED`。

### 5.2 REST API 清单（`/api/*`）

| 模块 | 方法与路径 | 核心能力与对齐点 |
| :--- | :--- | :--- |
| **工单核心** | `GET /api/issues` | 支持 `projectId`, `view=tree\|top`, `scope=all\|assigned_to_me\|reported_by_me\|unassigned\|overdue`, `status`, `type`, `priority`, `severity`, `assigneeId`, `tagId`, `startDate`, `endDate`, `q`, `limit`, `cursor` |
| | `POST /api/issues` | 创建工单/原子子单（传 `parentKey` 自动继承项目）；支持 `projectIds[]` 多项目建单、图片附件 `images[]`、自定义节点直达、`notifyEnabled`、`flowMode=AUTO\|KEEP` |
| | `GET /api/issues/{key}` | 一次返回完整上下文：工单详情、父单、子单列表、`openChildrenKeys`、`availableActions[]`、事件时间轴、通知统计 |
| | `PATCH /api/issues/{key}` | 内联编辑字段（需 `If-Match`），返回更新后工单与新 `rowVersion` |
| | `POST /api/issues/{key}/claim` | 原子认领无主 `OPEN` 工单，行锁防并发冲突 |
| | `POST /api/issues/{key}/transitions` | 执行 5 步流转流水线（支持快捷下一步与自定义目标节点、节点自动挂人、`artifactLinks`、`note`） |
| | `PUT /api/issues/{key}/assignees` | 整组替换主责与协同人（需 `If-Match`） |
| | `POST /api/issues/{key}/comments` | 追加进展说明与 `artifactLinks` |
| | `POST /api/issues/{key}/parent` | `action: ATTACH \| DETACH`，执行防环与深度 ≤3 校验 |
| | `POST /api/batch/assign` | 批量分发（`≤50` 条，`REPLACE \| APPEND` + `autoStart`） |
| **效能视图** | `GET /api/gantt` | 按 `groupBy=TREE\|PROJECT\|ASSIGNEE` 与筛选项返回排期树、临期/逾期标记 |
| | `GET /api/stats` | 返回 KPI 卡片、10 天趋势、6 维分布、人员维度统计（`rootOnly` 口径切换、`memberMode=assignee\|reporter`） |
| | `GET /api/audit-logs` | 分页检索 `platform_audit_log`（关键词/操作类型/模块/操作人/时间范围） |
| **配置管理** | `GET/POST/PATCH /api/projects` | 项目 CRUD、成员关联、负责人 `interfaceUserId`、项目标签、自定义 `workflow` 节点编排 |
| | `GET /api/employees` / `POST /api/employees/refresh` | 员工快照检索（带 `X-Directory-Stale`）与管理员手动触发同步 |
| | `GET/PATCH /api/members/{empId}` | 维护角色、标签（≤8）、`mcpEnabled` 开关 |
| | `GET/POST/PATCH/DELETE /api/tags` & `/api/tag-groups` | 全局标签与分组管理、排序调整 |
| **系统与通知** | `GET /api/notifications` & `POST /api/notifications/{id}/retry` | Outbox 通知台账查询与管理员手动重发 |
| | `GET /api/meta` | 自描述元数据（内置+项目状态、流转图、角色权限矩阵） |
| | `GET/PUT /api/config` & `GET /api/healthz` | `autoCloseDays`、MCP 限流配置与健康探针 |

### 5.3 MCP Server 工具与资源契约（`/mcp`）

- 传输协议：MCP 官方 **Streamable HTTP**，挂载于 FastAPI `/mcp`（`FastMCP(stateless_http=True)`，并在 `lifespan` 中托管 `mcp.session_manager.run()`）。
- 鉴权：未授权返 `401` + `WWW-Authenticate` 指向 `/.well-known/oauth-protected-resource`（RFC 9728）与 `/.well-known/oauth-authorization-server`（`issuer` 严格一致）；通过企微机器人「极简2号」完成 OAuth 2.1 + PKCE 登录，签发短期 JWT（1h）与轮换 Refresh Token（30d）。**严禁 Token 透传**。
- **8 个 Tools**（物理剔除 `close_issue`）：
  1. `list_issues(scope, projectId?, status?, type?, dueBefore?, limit<=50)`
  2. `get_issue_context(key)`（一次拿全字段、父子、时间轴与 `availableActions`）
  3. `claim_issue(key, idempotencyKey, comment?)`
  4. `start_issue(key, rowVersion, idempotencyKey)`
  5. `add_issue_comment(key, content, artifactLinks?, idempotencyKey)`
  6. `resolve_issue(key, rowVersion, resolutionNote, artifactLinks?, idempotencyKey)`
  7. `create_subticket(parentKey, title, description?, priority?, assigneeIds?, idempotencyKey)`
  8. `get_system_meta(projectId?)`
- **2 个 Resources**：
  1. `ticket://meta/workflow`
  2. `ticket://meta/permissions`

### 5.4 企微机器人「极简2号」入站接口（`/hermes/v1/*`）

- **令牌分离**：`HERMES_READ_TOKEN` 仅用于 `GET /hermes/v1/query`；`HERMES_WRITE_TOKEN` 仅用于 `POST /hermes/v1/action`。
- `GET /hermes/v1/query`：支持 `topic=bug&scope=self&actor=emp-002&limit=50&sort=updated_at:desc`，5 秒硬超时，纯查本地 PG。
- `POST /hermes/v1/action`：白名单动作 `claim | fix | close | create`；强制校验 `idempotency_key` 写入 `command_action_log`；严格以 `actor` 为唯一权限主体；`fix / close` 走 FR-008 父子拦截与 Outbox 通知。

---

## 6. 前端工作台与交互设计规范（对齐 `bugtrack_lite_bug.html`）

前端 SPA 必须完整还原交互式原型中的 7 大核心视图与 4 大通用交互组件：

### 6.1 七大工作台视图

1. **工单列表 (`list`)**：
   - 快捷视角：全部 / ✨ 我的待办 / 🙋 待认领池 / ⏰ 已逾期 / 🌳 仅根工单；展开全部子单按钮；超时自动关闭设置 Popover（设置 N 天后自动关闭）。
   - 精细筛选：状态、类型、优先级、严重程度、经办人、工种标签、起止时间、关键词检索。
   - 表格交互：树形缩进展示父子工单、子单完成进度徽章、行内快速「认领」或「详情」、多选悬浮操作条（「批量分发」）。
2. **甘特图 (`gantt`)**：
   - 分组切换：`父子树形 (TREE)` / `按项目 (PROJECT)` / `按经办人 (ASSIGNEE)`；缩放：`日视图` / `周视图`；「仅根工单」与「定位今天」按钮。
   - 颜色图例：进行中/待处理、临期（≤2天）、已逾期、已解决/已关闭；点击时间条直达工单详情抽屉。
3. **统计看板 (`stats`)**：
   - 口径切换：`含原子工单` vs `仅根工单`；时间范围：`全部 / 近7天 / 近30天 / 本月 / 自定义起止日期`。
   - 可视化模块：KPI 概览卡片、近 10 天新建 vs 解决趋势图、6 维分布图（项目、状态、类型、优先级、严重程度、工种标签）、人员维度统计表（切换经办人/报告人视角，含平均耗时与闭环完成率）。**所有卡片、分布条与成员行均支持点击下钻回工单列表并自动带入筛选条件**。
4. **操作记录 (`audit`)**：
   - 全平台 `CREATE / UPDATE / DELETE` 实时审计列表，支持模块、操作类型、操作人、时间范围与关键词筛选。
5. **项目管理 (`projects`)**：
   - 项目卡片网格、新建/编辑弹窗（含 2-6 位 `code` 校验、成员关联、负责人、项目标签、状态节点编排）、项目详情抽屉。
6. **人员管理 (`members`)**：
   - 展示「组织架构只读同步」标识与缓存降级提示；支持按角色/标签/时间筛选；编辑成员角色、标签（≤8）与 MCP 启用开关；离职人员未关闭工单高亮提示。
7. **标签管理 (`tags`)**：
   - 顶部分组过滤胶囊；表格展示标签色块、分组、人员/项目引用数、上移/下移排序、编辑与删除；支持弹窗内联「新增分组」。

### 6.2 四大核心交互组件

1. **统一选人器 (`UnifiedPeoplePicker`)**：渐进式设计——默认展示当前项目成员 → 顶部提供全局标签胶囊快速过滤 → 勾选「搜全员」或输入关键词可检索全员兜底 → 高亮项目负责人与最近常选成员。
2. **工单新建/编辑弹窗 (`IssueFormModal`)**：支持多项目选择（首选项为主编号前缀）、父工单关联（锁定继承项目）、问题描述「一键填充专业模板」、最多 5 张图片上传、流转模式与「自定义流转」指定下一环节处理人、消息通知开关。
3. **工单详情抽屉 (`IssueDetailDrawer`)**：默认只读展示（含父单跳转、原子子项进度与新建子单入口、图片左右轮播、解决说明、变更历史时间轴带渠道标签），点击右上角「编辑」切换编辑态；保存时校验 `If-Match`，若后端返 `409 CONFLICT` 则弹出**「内容已被他人修改」**冲突决策弹窗（放弃修改 / 加载最新并重试）。
4. **状态节点编排器 (`WorkflowEditor`)**：支持对项目流程节点进行增删、重命名、选色、分类（`TODO / IN_PROGRESS / DONE`）、上下排序，以及在每个节点上挂载默认处理人并设星标主责。

---

## 7. 后台任务、安全与运维保障

1. **三个常驻 `asyncio` 后台 Worker**：
   - **Outbox 通知 Worker**：每 2 秒 `SELECT ... FOR UPDATE SKIP LOCKED LIMIT 20` 抢占到期记录，4 路并发调 Hermes `POST /v1/notify`，按 `10s → 30s → 2m → 10m → 30m` 退避重试 ≤5 次；`400/404` 置 `SKIPPED`，`401/403` 置 `FAILED` 终态并告警。
   - **员工目录同步 Worker**：每 10 分钟抢占 `pg_try_advisory_lock`，游标全量拉取 `GET /v1/employees?limit=100`，单事务 UPSERT；超 30 分钟未成功触发 `X-Directory-Stale: true` 降级。
   - **超时自动关闭 Worker**：每 1 小时（前端可配置天数 `autoCloseDays`）扫描 `status = 'RESOLVED'` 且 `resolved_at <= now() - autoCloseDays`、项目 `CLOSED` 节点启用、且无未关闭原子子项的工单，自动流转为 `CLOSED`，写入 `is_auto = true` 事件并通知报告人。
2. **服务端环境变量清单**：`DATABASE_URL`、`EMPLOYEE_CLIENT_ID / SECRET`、`HERMES_API_TOKEN / CLIENT_ID`、`HERMES_READ_TOKEN / WRITE_TOKEN`、`JIXING2_OAUTH_CLIENT_ID / SECRET`、`MCP_JWT_SIGNING_KEY`。

---

## 8. 从 0 → 1 → 2 → N 端到端实施路线图（AI Coding 任务单）

AI 编程助手请严格按以下 4 个阶段依次生成代码并执行验收命令：

### Phase 0（0 → 0.5）：工程骨架与纯领域内核
- **目标**：搭建仓库骨架、Docker Compose PostgreSQL 环境，完成 100% 纯 Python 领域层与单测。
- **核心任务**：
  1. 初始化 `backend/`（`pyproject.toml`, `FastAPI`, `SQLAlchemy`, `Alembic`, `pytest`）与 `frontend/`（Vite + React + TS + Tailwind）及 `docker-compose.yml`。
  2. 实现 `app/domain/` 全模块：`common.py`、`workflow.py`（自定义节点与分类）、`issue.py`（聚合根、5 步流转流水线、防环与深度 ≤3、拦截式联动、原子认领）、`project.py`、`member.py`（权限矩阵）、`tag.py`、`notification.py`。
  3. 编写 `tests/domain/` 单元测试覆盖全部领域不变量。
- **验收门禁（Exit Gate）**：
  - `cd backend && pytest tests/domain -v` 全部通过（0 外部 DB/网络依赖，执行时间 < 1s）。

### Phase 1（0.5 → 1）：持久化、核心 REST API 与 Web MVP
- **目标**：打通 PostgreSQL 落盘、核心工单/项目/成员/标签 CRUD 及 Web 端工单列表闭环。
- **核心任务**：
  1. 定义 `app/infrastructure/orm/` 与 Alembic 初始迁移脚本，内置演示种子数据初始化脚本（对齐 `bugtrack_lite_bug.html` 中的 `APP`/`IOT`/`ADM` 项目、5 名初始成员、标签与父子示例工单）。
  2. 实现 `app/application/`（含 `idempotency.py`、`issue_svc.py` 9 步写路径、`project_svc.py`、`member_svc.py`、`tag_svc.py`）。
  3. 实现 `app/api/` 核心路由（`/api/issues*`, `/api/projects*`, `/api/members*`, `/api/tags*`, `/api/tag-groups*`, `/api/meta`, `/api/healthz`）及统一可行动错误处理器。
  4. 搭建前端主框架（侧边栏 + 操作人切换）、`IssueListPage`（快捷视角、精细筛选、树形列表）、`IssueFormModal`、`IssueDetailDrawer`（含 409 冲突决策弹窗）、`ProjectsPage`、`MembersPage`、`TagsPage`、`UnifiedPeoplePicker`。
- **验收门禁（Exit Gate）**：
  - `pytest tests/api` 通过：覆盖建单、父子拆解与拦截 `409 PARENT_BLOCKED_BY_CHILDREN`、原子认领并发 `409 ALREADY_CLAIMED`、乐观锁 `409 CONFLICT`。
  - 前端 `npm run build` 无 TS 错误，浏览器端可完成从建单 → 认领 → 拆解子单 → 解决 → 关闭的全流程。

### Phase 2（1 → 2）：效能视图、流程编排与自动化闭环
- **目标**：补齐 V2 原型的全部高级特性，达到完整产品体验。
- **核心任务**：
  1. 后端实现 `analytics_svc.py`（`/api/gantt`, `/api/stats`, `/api/audit-logs`）与 `autoclose_worker.py`（超时自动关闭 + `/api/config`）。
  2. 完善项目状态节点自定义编排（`WorkflowEditor` 增删改排 + 节点挂人自动指派）与详情抽屉「自定义流转」面板。
  3. 前端实现 `GanttPage`（3 种分组 + 日/周视图 + 定位今天）、`StatsPage`（口径切换 + 6 维图表 + 人员表 + 点击下钻）、`AuditLogPage`、批量分发弹窗（`REPLACE / APPEND`）与图片附件轮播。
- **验收门禁（Exit Gate）**：
  - 甘特图、统计看板下钻、自定义流程流转自动挂人、操作记录审计、超时自动关闭集成测试全部通过。

### Phase 3（2 → N）：三端同源与企业级集成（MCP + 极简2号 + Outbox）
- **目标**：上线 AI Agent 一等渠道（MCP）、企微机器人双向协同与高可靠异步通知。
- **核心任务**：
  1. 实现 `app/mcp/`：`FastMCP(stateless_http=True)` 挂载 `/mcp`（`lifespan` 托管 `session_manager.run()`），注册 8 个 Tools + 2 个 Resources，集成 OAuth 2.1 + PKCE（`/.well-known/*`）与极简2号登录，实现按 `employee_id` 滑动窗口限流与 `mcp_enabled` 实时校验。
  2. 实现 `app/infrastructure/workers/outbox_worker.py` 与 `adapters/outbound/hermes_pusher.py`，上线 `/api/notifications` 查询与手动重发。
  3. 实现 `app/infrastructure/workers/employee_sync.py` 与 `adapters/outbound/employee_client.py`，支持 `X-Directory-Stale: true` 降级与离职自动联动。
  4. 实现 `app/adapters/inbound/hermes_command.py`（`/hermes/v1/query` & `/hermes/v1/action`），配置 `nginx` 反代与 `docker-compose.yml` 生产化部署。
- **验收门禁（Exit Gate）**：
  - `pytest tests/mcp tests/integration` 全绿：验证 MCP 无法调用关闭工单、幂等重放、`429` 限流、员工停用即刻 `403`、Outbox 退避重试零重复、员工同步降级头与 Hermes 入站命令闭环。
  - 可通过 `claude mcp add --transport http` 或 `codex mcp add` 成功连接 `/mcp` 完成端到端认领与解决工单。

# Hermes `bug` 后端切换至 jxproject —— 对接与切换说明

> 日期：2026-12-02（2026-11-23 修订 owner 切换流程）
> 发起：Hermes 服务台（极简2号）
> 审批通道：**极简5号**（魏明伟提交 → 黄本华审批 → 极简5号 执行）
> 对象：魏明伟 / jxproject（TickPatch）
> Hermes 主机：<HERMES_HOST>

## 0. 先看这里：需要回复的 4 项

1. **jxproject base URL**：Hermes 主机 `<HERMES_HOST>` 可访问，不带尾部 `/`。
2. **出站 Bearer token**：jxproject 签发；不要用 notify 的 `hns_...` 入站令牌；请通过安全渠道交付，不要发群或明文。
3. **actor 方案**：是否接受企微 userid（如 `J16260049`）作为 actor；若不接受，请提供「企微 userid/工号 → jxproject 账号」映射，并说明映射的持久化位置。
4. **历史工单方案**：OpenProject 的 `#2746` 这类旧 ID 是否迁移或映射到 jxproject；不迁移的话，切换后旧详情链接会失效。

另请确认：5 个接口已按契约自测通过、`HERMES_ALLOWED_SOURCE_IPS` 已包含 `<HERMES_HOST>`、可切换时间窗口。

## 1. 结论

Hermes 侧切换机制已经就绪：**只改 3 个环境变量 + 重启 command-service**，`bug` 命令的 5 个动作就会全部从 OpenProject 切到 jxproject，不需要改代码。

当前生产仍走 OpenProject，原因是 `COMMAND_BUG_BACKEND` 未设置，默认值就是 `openproject`；Hermes 侧也还没有 jxproject 的 base URL 和出站 token。不是接口代码问题。

## 2. 当前状态（2026-12-02 核对）

| 项 | 当前值 |
|---|---|
| command-service | PID 17110，运行中 |
| `COMMAND_BUG_BACKEND` | 未设置 → 默认 `openproject` |
| OpenProject 兜底地址 | `OP_BASE_URL` 默认 `http://<HERMES_HOST>:8080` |
| OpenProject 令牌 | `~/.hermes/notify-token`（服务端文件，不在本文档） |
| jxproject base URL / token | **未配置** |
| 员工目录 jxproject 映射 | 54 人中 0 人；当前会回退企微 userid |
| 日志路径特征 | 当前 `cmd op.call` 为 `/hermes/v1/bugs`、`/hermes/v1/work_package/...`（OpenProject 兜底） |

## 3. 切换机制（Hermes 侧）

### 3.1 环境变量

写入 Hermes 的 `~/.claude/.secrets.env`（权限 600，不进仓库），由 `run.sh` 注入：

```sh
COMMAND_BUG_BACKEND=jxproject
COMMAND_JXPROJECT_BASE_URL=https://<jxproject-host>
COMMAND_JXPROJECT_TOKEN=<jxproject 签发的出站 token>
COMMAND_JXPROJECT_TIMEOUT=5
COMMAND_JXPROJECT_DETAIL_URL=https://<jxproject-host>/items/{id}   # 可选
```

- `COMMAND_JXPROJECT_BASE_URL` 不带尾部 `/`。
- `COMMAND_JXPROJECT_TOKEN` 是 **Hermes → jxproject** 的出站令牌，和 jxproject → Hermes notify 的 `hns_...` 入站令牌不是同一个。
- 改完必须重启 command-service；环境变量在进程启动时读取。

### 3.2 生效后的调用链

`CommandService` 启动时检测到 `COMMAND_BUG_BACKEND=jxproject`，构造 `JxProjectBackend`；随后：

| Hermes 动作 | 调用 jxproject |
|---|---|
| 查询 `bug` / `bugs` | `GET /hermes/v1/query?topic=bug&scope=self&actor=...` |
| 详情 | `GET /hermes/v1/item?topic=bug&id=...&actor=...` |
| 新建表单选项 | `GET /hermes/v1/form_options?actor=...` |
| 开始/修复/关闭/重开 | `POST /hermes/v1/action` |
| 新建工单 | `POST /hermes/v1/work_packages` |

认证头统一为 `Authorization: Bearer <COMMAND_JXPROJECT_TOKEN>`。

### 3.3 actor 规则

1. 员工目录 `accounts.jxproject.username`；
2. 没有该字段时回退 `wecom_userid`（如 `J16260049`）。

请确认 jxproject 是否接受企微 userid。若不接受，需要提供映射，并且映射要落在员工目录的**生成源**，不要手工改 `~/.hermes/wecom-directory.json`（会被下一次同步覆盖）。

### 3.4 owner 变更（一句话申请 → 黄本华审批 → 极简5号 执行）

owner 是治理字段，不允许业务系统直接改。变更只走一条通道：

**魏明伟在极简5号 里发一句话即可**（不用记格式、不用填单）：

```
申请执行 owner 切换：bug -> jxproject
```

（后面想补一句原因、或带上附件都可以，不强制。）

极简5号 收到后自动完成：建单 `CRQ-YYYYMMDD-NN` → 转黄本华审批 →
黄本华回「同意」或「驳回」→ 同意后执行切换 → 回读校验 → 回执魏明伟与黄本华。

| 项 | 规则 |
|---|---|
| 谁能申请 | 只认魏明伟（userid `wo4QIrEQAA7SfXdAwQLGMakSlEpXtHLg`） |
| 谁能审批 | 只认黄本华；申请人不能自批，极简5号 不代批 |
| 执行接口 | `POST /admin/api/commands/<命令>/owner` `{"system_id":"<目标>"}` |
| 校验 | 执行后回读 `GET /admin/api/commands/owners`，不一致即判失败 |
| 回滚 | 同接口改回 `platform`，属新申请，仍需审批 |

前置条件（一次性）：极简5号 白名单含 `weimingwei`、企微后台5号可见范围含魏明伟、
且他先私聊5号一句（企微限制：bot 不能主动给没说过话的人发消息）。

> 其他命令类申请（命令定义上线/变更/下线、killswitch、reload）同样只需一句话，
> 走同一条通道，不新增直连 admin 的口子。

### 3.5 回滚

```sh
COMMAND_BUG_BACKEND=openproject   # 或直接删除该变量
```

重启 command-service。回滚只影响后端选择，不改命令声明、卡片模板和历史记录；jxproject 侧已执行的动作需在 jxproject 处理，Hermes 不做跨系统补偿。

## 4. jxproject 接口自测清单

请在提供的 base URL 上逐项自测，并把结果回复给 Hermes。

### 4.1 查询

```sh
curl -sS "$BASE/hermes/v1/query?topic=bug&scope=self&actor=weimingwei&limit=3" \
  -H "Authorization: Bearer $TOKEN"
```

期望：`200`，`{"ok":true,"items":[...],"total":...,"summary":{...}}`；`scope=self` 只返回该 actor 可见的记录。

### 4.2 详情

```sh
curl -sS "$BASE/hermes/v1/item?topic=bug&id=APP-109&actor=weimingwei" \
  -H "Authorization: Bearer $TOKEN"
```

期望：`{"ok":true,"work_package":{...}}`；可选返回 `view_url`。

### 4.3 表单选项

```sh
curl -sS "$BASE/hermes/v1/form_options?actor=weimingwei" \
  -H "Authorization: Bearer $TOKEN"
```

期望：`{"ok":true,...}`，包含新建表单需要的项目/类型/优先级等选项。

### 4.4 操作

```sh
curl -sS -X POST "$BASE/hermes/v1/action" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"start","target_id":"APP-109","actor":"weimingwei","params":{"confirm":true},"idempotency_key":"test-001"}'
```

期望：`{"ok":true,"already":false,"work_package":{...}}`；重复同一 `idempotency_key` 应返回 `already:true` 或等价结果，不重复执行。

### 4.5 新建

```sh
curl -sS -X POST "$BASE/hermes/v1/work_packages" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"actor":"weimingwei","idempotency_key":"test-002","subject":"联调测试","description":"Hermes 切换自测"}'
```

期望：`{"ok":true,"work_package":{"id":"APP-...",...}}`；同一幂等键重复提交只建一单。

### 4.6 错误与权限

- 错误统一返回 `{"ok":false,"error":"可读原因"}`，HTTP 状态码语义正确（401/403/404/409/5xx）。
- 无权限 actor 返回 `403`；不得泄露他人数据。
- 超时/5xx 时 Hermes 会降级成“业务系统暂不可用”卡片，不崩溃。

## 5. 切换顺序（Hermes 执行，jxproject 配合）

1. jxproject 提供 base URL、出站 token、actor 方案、5 接口自测结果。
2. Hermes 在**临时实例**设置 `COMMAND_BUG_BACKEND=jxproject`，用黄本华/魏明伟账号跑查询、详情、表单、建单、操作。
3. 生产低峰窗口：改 `~/.claude/.secrets.env` 并重启 command-service。
4. 立即验证：日志 `cmd op.call` 应出现 `/hermes/v1/query|item|action|form_options|work_packages`，不再出现 `/hermes/v1/bugs`。
5. 全量切换后，由**魏明伟向极简5号提交 owner 切换申请**（`bug` → `jxproject`），
   转黄本华批准后由极简5号 执行并回读校验（详见 3.4）；**Hermes 不单方面改 owner**。
6. 观察 24 小时：错误率、超时、重复建单、权限拒绝。
7. 异常时按 3.5 回滚。

## 6. 验收清单

- [ ] `bug` / `bugs` 只返回 actor 自己的记录
- [ ] 详情页字段、状态、链接正确
- [ ] 新建表单选项正常
- [ ] 同一 `idempotency_key` 重复建单只产生一单
- [ ] 开始处理 / 修复 / 关闭 / 重开 四个动作，二次确认生效
- [ ] 无权限 actor 返回 403，不泄露他人数据
- [ ] Hermes 日志无 `/hermes/v1/bugs`，全部走 jxproject 的 5 个接口
- [ ] 超时/错误时卡片提示友好，服务不崩溃

## 7. 切换风险（请一起确认）

1. **旧工单 ID / 链接失效**：OpenProject 的 `#2746` 与 jxproject 的 `APP-109` 是两套编号。切换后，Hermes 已发出的 7 天详情链接会改走 jxproject；若旧 ID 不存在会报错。需要确认：迁移数据、提供旧 ID 映射，或接受旧链接失效并提前通知用户。
2. **当前只能全局切换**：没有按用户灰度开关。canary 只能在临时实例或低峰短窗口做，切换瞬间所有 `bug` 用户都会走 jxproject。
3. **员工映射**：0/54 映射；若 jxproject 不接受企微 userid，必须先补映射，否则所有调用会以 `J16260049` 这类 userid 作为 actor，可能 403 或数据隔离错误。
4. **令牌方向**：不要把 notify 的 `hns_...` 入站令牌当作出站 token；两者职责不同。

## 8. 请回复

```
base URL：
token 交付方式（安全渠道）：
5 接口自测：通过 / 未通过（附结果）
actor 方案：接受企微 userid / 提供映射
历史工单方案：迁移 / 映射 / 接受旧链接失效
可切换时间窗口：
```

> **owner 切换不在此列**：改 owner 不由 jxproject 或 Hermes 单方面执行，
> 由魏明伟向极简5号提交申请、黄本华批准后执行（流程见 3.4）。其他命令相关申请同理。

# AI Mate

可运行、可验证、具备完整 Agent 执行闭环的 AI 任务协作系统。当前版本已完成 V1.3 + 最终自主工程升级：支持项目级 Git 版本、Playwright 浏览器验收、多角色单 Agent、预算暂停、Reviewer、数据库结构分析、最终交付包与完整工作台。

核心闭环：**用户提出目标 → AI 制定计划 → 用户确认 → 系统执行 → 检查结果 → 继续或调整 → 保存状态并可恢复**

> 项目规范见 `AGENTS.md`（最高优先级）；需求原文见 `docs/AI-Mate-实施方案.md`；进度见 `docs/开发路线与差距分析.md`。

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | React 19 + TypeScript + Vite 8 + Tailwind CSS 4 |
| 后端 | Node.js + Express 5 + TypeScript（Node 24 原生运行，无需编译） |
| 校验 | Zod（API 入参 + 模型输出） |
| 数据库 | SQLite（Node 内置 `node:sqlite`） |
| 测试 | Vitest + Supertest |
| 模型 | OpenAI 兼容 HTTP 接口（当前 DeepSeek） |

## 目录结构

    AI-Mate/
    ├─ AGENTS.md              项目规范（技术栈、架构原则、四周验收标准）
    ├─ docs/                  方案书原文、开发路线与差距分析
    ├─ shared/types.ts        前后端共用：状态枚举、流转规则、DTO 类型
    ├─ server/
    │  ├─ src/
    │  │  ├─ app.ts           组装 Express（不打开数据库，便于测试）
    │  │  ├─ index.ts         启动入口（listen + 优雅退出）
    │  │  ├─ config.ts        环境变量与数据库路径
    │  │  ├─ db.ts            四张表 + 事务 + 数据访问函数
    │  │  ├─ schemas.ts       Zod 校验与状态枚举
    │  │  ├─ model.ts         OpenAI 兼容调用（未来替换 Agents SDK 只改这里）
    │  │  ├─ middleware/      validate（参数校验）、error（统一错误）
    │  │  ├─ routes/          health / projects / tasks / model
    │  │  └─ services/        taskRules（依赖合法性等业务规则）
    │  ├─ tests/              Vitest + Supertest（12 个用例）
    │  ├─ scripts/db-test.ts  四表 + 事务 + 级联删除自检
    │  ├─ migrations/          SQL 迁移（001_init.sql，启动时自动执行）
    │  └─ data/               SQLite 数据库（已 gitignore）
    ├─ client/src/
    │  ├─ App.tsx             顶栏 + 标签页（任务 / 模型自检）
    │  ├─ api.ts              类型化 API 封装与状态字典
    │  └─ components/         ProjectPanel / TaskBoard / ModelCheck
    └─ .env.example           环境变量模板

## 快速开始

    npm run setup                     # 一次性安装 root / server / client 依赖
    Copy-Item .env.example .env       # 然后填写 MODEL_API_KEY（当前已配 DeepSeek）
    npm run dev                       # 后端 3001 + 前端 5173

打开 http://localhost:5173

## 常用命令

| 命令 | 作用 |
|---|---|
| `npm run dev` | 同时启动前后端 |
| `npm run dev:server` / `npm run dev:client` | 单独启动 |
| `npm test` | 服务端测试（Vitest + Supertest，使用内存数据库） |
| `npm run typecheck` | 服务端 TypeScript 类型检查 |
| `npm run build` | 前端类型检查 + 生产构建 |
| `npm run check` | 完整本地检查：前端构建 → 服务端类型检查 → 后端测试 |
| `npm run db:test` | 四表 + 事务 + 级联删除 自检 |
| `npm run health` | 命令行访问 /health |
| `npm run e2e:v13` | V1.3 端到端验收（默认为确定性模型替身 + 真实文件/命令/验证） |
| `npm run e2e:v13 -- --live` | 使用 `.env` 的真实模型服务执行 V1.3 端到端验收 |
| `npm run e2e:final` | 最终升级综合验收：真实 Chrome、SQLite、Git、测试和交付文档（模型替身） |
| `npm run e2e:final -- --live` | 使用真实 DeepSeek 完成全流程网站开发与浏览器验收 |

## 数据模型

| 表 | 关键字段 |
|---|---|
| `projects` | id, title, goal, status |
| `tasks` | id, project_id, title, description, status, dependencies(JSON), plan_version, order_index, requires_approval, acceptance_criteria, requirement_refs, acceptance_criteria_refs, architecture_modules, attempts, max_attempts, last_error |
| `runs` | id, task_id, attempt, status, input, output, error, started_at, finished_at |
| `artifacts` | id, task_id, project_id, type, name, content |
| `plan_versions` | id, project_id, version, source, summary, raw_output, requirement_id, requirement_version, architecture_id, architecture_version, prompt_id, prompt_version, model, requirement_snapshot, architecture_snapshot |
| `prompt_usages` | id, prompt_id, prompt_version, prompt_name, rendered_summary, created_at |
| `project_requirements` | id, project_id, version, goal, functional_requirements, constraints, acceptance_criteria, open_questions, status, source, prompt_id, prompt_version, model |
| `project_architectures` | id, project_id, requirement_id, version, summary, tech_stack, modules, data_model, api, risks, status, source, prompt_id, prompt_version, model |
| `project_workspaces` | project_id, workspace_key, template, status（V1.3） |
| `agent_steps` / `tool_calls` | 代码 Agent 动作、参数、结果、观察（V1.3） |
| `command_runs` / `file_changes` | 固定命令输出、退出码、文件修改 diff（V1.3） |
| `workspace_checkpoints` / `verification_results` / `approval_requests` | 检查点、真实验证与人工审批（V1.3） |

外键 `ON DELETE CASCADE`：删除项目会级联删除其任务、执行记录、产物、需求分析与架构设计。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 服务 / 模型 / 数据库（四表计数） |
| POST / GET | `/api/projects` | 创建（title + goal）/ 列表（带任务统计） |
| GET / PATCH / DELETE | `/api/projects/:id` | 详情（含 tasks）/ 修改 / 删除（级联） |
| GET / POST | `/api/projects/:id/tasks` | 任务列表 / 创建任务 |
| GET / PATCH / DELETE | `/api/tasks/:id` | 任务详情（含 runs）/ 修改 / 删除 |
| GET | `/api/projects/:id/artifacts` | 项目产物 |
| POST | `/api/chat` · GET `/api/models` | 模型连通性自检（不写数据库） |
| GET / PUT | `/api/projects/:id/requirement` | 查看 / 保存结构化需求 |
| POST | `/api/projects/:id/requirement/generate` | 调用模型生成并保存需求草稿 |
| POST | `/api/projects/:id/requirement/confirm` | 确认需求 |
| GET / PUT | `/api/projects/:id/architecture` | 查看 / 保存架构设计 |
| POST | `/api/projects/:id/architecture/generate` | 基于已确认需求生成架构设计 |
| POST | `/api/projects/:id/architecture/confirm` | 确认架构设计 |

错误统一为：`{ "error": { "code": "...", "message": "...", "details": [...] } }`

## 当前进度（第 1 周已完成）

- [x] 四表数据模型 + 事务 + 级联删除
- [x] 任务/项目 CRUD API（全部 Zod 校验）
- [x] 依赖合法性校验（不存在 / 自我依赖 / 重复 / 跨项目 → 400）
- [x] Tailwind 任务列表页（创建项目、创建任务、改状态、删除）
- [x] Vitest + Supertest 12 个用例
- [x] 重启后端数据仍在（已实测）
- [ ] 第 2 周：任务规划引擎（模型生成计划 + Zod 校验 + 用户确认）
- [ ] 第 3 周：执行引擎 / 受控工具 / 验证器 / 恢复
- [ ] 第 4 周：任务地图 / 工作台 / 审批界面 / 自动化测试 / 演示

## 状态流转白名单

状态机定义在 `shared/types.ts`（前后端共用）。非法跳转由后端返回 **409 `INVALID_TRANSITION`**（附 `allowed` 列表），前端下拉只显示合法选项。

| 实体 | 允许的流转 |
|---|---|
| 项目 | draft → planning / awaiting_confirmation / cancelled；planning → awaiting_confirmation / running / draft / cancelled；awaiting_confirmation → running / planning / cancelled；running → done / failed / cancelled；done 为终态；failed → planning / cancelled；cancelled → draft |
| 任务 | pending → running / succeeded / cancelled；running → succeeded / failed / needs_review / cancelled；needs_review → succeeded / failed / cancelled；failed → pending / cancelled；succeeded 为终态；cancelled → pending |

## 数据库迁移

- 迁移文件放在 `server/migrations/NNN_name.sql`，按版本号顺序执行
- 已执行版本记录在 `schema_version` 表，启动时自动补齐（幂等）
- `/health` 的 `db.schemaVersion` 可查看当前版本
- **新增/修改表结构必须写迁移文件，不要直接改 `db.ts`**

## Prompt 模块（V1.1）

- 统一位置：`server/src/modules/prompt/`
- 内置 Prompt：`planning.plan.generate`（v1 回退 / v2.0 兼容 / v2.1 完整追溯）、`requirement.analyze`、`architecture.design`、`github.search.queries`、`model.chat.self-check`
- Planner 联动：`planRouter` 读取已确认的 Requirement 和 Architecture；二者均为 `confirmed` 时使用 `planning.plan.generate@2.1.0`，否则回退 `1.0.0`，每次调用写入 `prompt_usages`
- 模板变量使用 `{{variable}}`，由 Zod 校验；同一 ID 支持多版本，默认选择最高版本
- 实际模型调用记录到 `prompt_usages`；`/api/chat` 保持“不写数据库”，只输出日志
- 详细说明：`docs/Prompt模块.md`

## Requirement 需求分析（V1.1）

- 结构化字段：项目目标、功能需求、约束条件、验收标准、待确认问题
- `requirement.analyze@1.0.0` 生成结果经 Zod 校验后保存到 `project_requirements`，并记录 Prompt 版本与模型名
- 编辑需求会重置为待确认；确认后 `status = confirmed` 并记录确认时间
- 前端入口：顶部「需求」标签页；可生成、手工编辑、保存草稿、确认需求
- 详细说明：`docs/Requirement模块.md`

## Architecture 架构设计（V1.1）

- 只能基于 `confirmed` 状态的需求生成架构；未确认时返回 `409 REQUIREMENT_NOT_CONFIRMED`
- 结构化字段：概述、技术栈、模块划分、数据模型、API 设计、风险
- `architecture.design@1.0.0` 生成结果经 Zod 校验后保存到 `project_architectures`，每次生成或手工保存递增 `version`
- 支持草稿 / 确认状态，确认后记录确认时间；前端顶部「架构」页可查看、生成和确认
- 详细说明：`docs/Architecture模块.md`

## 计划与任务追溯（V1.2）

- 迁移 `007_plan_traceability.sql` 只增加可空列或带默认值列，兼容旧计划数据
- `plan_versions` 记录 Requirement/Architecture 的 ID、版本、Prompt、模型、原始输出和上下文快照
- 任务保存 `requirementRefs`（F1、F2…）、`acceptanceCriteriaRefs`（A1、A2…）和 `architectureModules`（架构模块名）
- `GET /api/projects/:id/plan` 返回 `contextStatus`（current / stale / untracked）、`contextIssues` 和 `coverage`
- 计划上下文过期时保存/确认返回 `PLAN_CONTEXT_STALE`；旧计划不会被自动删除
- 旧计划没有追溯字段时仍可保存、读取和确认，状态为 `untracked`

## V1.3 代码执行与 Workspace

- 每个项目拥有独立目录 `server/workspaces/project-<id>`，由路径守卫、符号链接检查和大小/数量限制保护。
- 七个受控文件工具：`list_files` / `read_file` / `write_file` / `edit_file` / `create_file` / `delete_file` / `search_files`，全部经过 Zod 校验并记录日志。
- 单 Agent 只返回结构化 JSON 动作；最大迭代、总超时、有限修复和取消均由后端控制；Agent 不能修改任务状态。
- 固定命令白名单：`npm_install`（需审批）、`npm_test`、`npm_build`、`npm_check`；记录退出码、输出、耗时与超时/截断状态。
- 独立 Verification 根据真实文件变化和真实命令退出码判定；模型声称完成无效。
- 检查点、审批、diff、命令输出、Verification 和最终报告在页面「V1.3 代码执行工作台」展示。
- 迁移 `008_v13_code_execution.sql` 只新增表，不改旧表；旧项目和旧数据兼容。
- 新增主要 API：`GET /api/projects/:id/code-execution`、`POST /api/projects/:id/cancel`、`GET /api/projects/:id/approvals`、`POST /api/approvals/:id/approve|reject`、`/api/projects/:projectId/workspace/*`。
- 详细说明、环境变量、验收方式与安全边界见 `docs/V1.3代码执行.md`。

> **安全限制**：命令白名单不是操作系统沙箱。`npm test` / `build` / `check` 会执行项目脚本，脚本拥有当前系统用户的权限。只应执行可信项目；公网部署至少设置 `APP_PASSWORD`，高风险场景应放入独立容器或低权限账号。

## 计划引擎（W2）

- `POST /api/projects/:id/plan/generate`：调模型生成计划（**只预览，不落库**）
- `PUT /api/projects/:id/plan`：保存用户编辑后的计划（Zod + 依赖/环校验 → 写库、版本 +1、状态变 `awaiting_confirmation`）
- `GET /api/projects/:id/plan`：当前计划 + 历史版本
- `POST /api/projects/:id/plan/confirm`：确认执行 → `running`（W2 只切状态，执行引擎在 W3）

计划格式（`shared/types.ts` 的 `PlanDraft`）：任务用 `ref`（t1/t2…）表达依赖，必须有可验证的 `acceptanceCriteria`。
非法输出统一返回 `422`：`PLAN_INVALID` / `PLAN_DEPENDENCY` / `PLAN_CYCLIC`，**不会进入数据库**。
计划版本记录在 `plan_versions` 表；保存时只替换"未执行过（attempts=0 且 pending）"的旧任务。

## 局域网访问（手机 / 其他电脑）

开发服务器已监听所有网卡，同一 Wi-Fi 下可用局域网 IP 访问：

```powershell
# 查看本机局域网 IP
ipconfig | findstr IPv4
# 然后在手机/其他电脑打开
#   http://<你的局域网IP>:5173
```

首次访问若被阻止，请在**管理员 PowerShell** 放行防火墙：

```powershell
netsh advfirewall firewall add rule name="AI Mate 5173" dir=in action=allow protocol=TCP localport=5173
netsh advfirewall firewall add rule name="AI Mate 3001" dir=in action=allow protocol=TCP localport=3001
```

⚠️ 安全提示：本地开发默认不启用密码；可在 `.env` 设置 `APP_PASSWORD` 后重启。公网访问请使用 HTTPS 隧道或云平台，并务必设置访问密码；同时阅读 `docs/V1.3代码执行.md` 的安全边界。

## 任务地图与工作台（W4）

- 任务板支持「列表 / 任务地图」切换：地图按依赖层级排列，箭头表示依赖，颜色表示状态
- 点击任务打开详情：完成标准、工具、尝试次数、执行记录、产物
- 顶部提供「批准并继续」「重试失败任务」「重新规划」入口
- 执行日志展示每次尝试的状态与错误

## 演示与验证

- `docs/演示脚本.md`：5 分钟演示流程与常见提问
- `docs/干净环境验证.md`：从克隆到冒烟检查的完整清单

## 最终自主工程升级

- 项目级 Git：每项目独立仓库，区分 `agent / user / system` 提交，支持 diff 和保留历史的 `revert` 回滚；拒绝覆盖未提交用户修改。
- Playwright + 本机 Chrome/Edge：自动启动 dev/start，检查首页、控制台、网络错误，执行受控交互并保存截图。
- 多角色单 Agent：Developer / Database / Tester / Debugger 角色选择；Reviewer 采用确定性检查，不额外消耗模型预算。
- 预算控制：项目级模型调用次数、Token 和估算成本上限，超限保存进度后安全暂停。
- 数据库支持：固定 `npm_db_test` 审批命令、migrations 修改审批、SQL 迁移结构分析。
- 最终交付：自动生成架构、数据库、API、环境、安装启动、测试、Verification、已知问题和部署等 10 份文档，并提交到 Git。
- 前端工作台新增 Git 差异/回滚、浏览器截图、Agent 预算设置和最终交付包预览/导出。
- 详细说明和安全边界：`docs/最终升级与自主工程.md`。

> **安全限制**：宿主模式不是操作系统沙箱。不可信项目必须设置 `trusted=false`，真正执行不可信代码应放入容器、虚拟机或低权限账号。
## 工程质量（V1.1 P0）

- GitHub Actions：`.github/workflows/ci.yml` 在 push / pull_request 时安装依赖并执行前端构建、后端测试和类型检查；不依赖本地 `.env` 或真实模型 API Key。
- 启动校验：`server/src/config.ts` 使用 Zod 校验环境变量格式；格式错误时打印明确字段和修正提示并停止启动。`MODEL_API_KEY` 允许在本地开发时留空。
- 错误码：见 `docs/错误码.md`。

## 环境要求

Node.js 24+（用到内置 `node:sqlite` 与原生 TypeScript 运行能力），无需 Python 或编译工具链。

## 排错

- **PowerShell 提示"禁止运行脚本"**：`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`，然后重开窗口
- **前端提示"后端离线"**：先 `npm run dev:server`
- **模型未配置**：编辑 `.env` 的 `MODEL_API_KEY`（DeepSeek 控制台申请）后重启后端
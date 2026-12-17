# AI Mate Prompt 模块（V1.1）

本模块把模型 Prompt 从业务代码中抽离出来，提供稳定的 Prompt ID、版本号、模板变量校验和调用记录。

## 目录结构

```text
server/src/modules/prompt/
├─ registry.ts     Prompt 注册表、模板渲染、版本选择和错误类型
├─ definitions.ts  默认 Prompt 定义（Plan / Requirement / Architecture / GitHub / 模型自检 / 代码 Agent）
├─ usage.ts        Prompt 调用记录（SQLite）和日志
└─ index.ts        统一对外入口 renderPrompt / renderPromptForCall
```

## 当前 Prompt

| Prompt ID | 版本 | 变量 | 使用位置 | 是否写入调用记录 |
|---|---|---|---|---|
| `planning.plan.generate` | `1.0.0` | `goal` | `server/src/services/planner.ts`（无确认上下文回退） | 是 |
| `planning.plan.generate` | `2.0.0` | `goal`、`requirementJson`、`architectureJson` | `server/src/services/planner.ts`（兼容保留） | 是 |
| `planning.plan.generate` | `2.1.0` | `goal`、`requirementJson`、`architectureJson` | 兼容保留（V1.2 完整追溯） | 是 |
| `planning.plan.generate` | `3.0.0` | `goal`、`requirementJson`、`architectureJson` | `server/src/services/planner.ts`（Requirement 与 Architecture 均为 confirmed，允许 code/test 工具） | 是 |
| `coding.agent` | `1.0.0` | `goal`、`taskJson`、`contextJson`、`workspaceFiles`、`lastObservation`、`errorLog`、`history` | `server/src/modules/coding/codeAgent.ts` | 是 |
| `coding.error-recovery` | `1.0.0` | 同上 | 代码 Agent 在命令/Verification 失败后进入有限修复 | 是 |
| `coding.action-validation` | `1.0.0` | `taskJson`、`verificationJson`、`diffSummary`、`workspaceFiles` | 生成最终执行报告（失败时回退到确定性报告） | 是 |
| `coding.database` | `1.0.0` | 同代码 Agent | Database Agent：迁移、表结构、开发数据库测试与审批边界 | 是 |
| `coding.tester` | `1.0.0` | 同代码 Agent | Tester：自动化测试与受控 browser_check | 是 |
| `requirement.analyze` | `1.0.0` | `goal` | `server/src/modules/requirement/analysis.ts` | 是 |
| `architecture.design` | `1.0.0` | `goal`、`requirementJson` | `server/src/modules/architecture/analysis.ts` | 是 |
| `github.search.queries` | `1.0.0` | `goal` | `server/src/services/github.ts` | 是 |
| `model.chat.self-check` | `1.0.0` | `message` | `server/src/routes/model.ts` | 否，只写结构化日志 |

`/api/chat` 继续遵守原有“不写数据库”的接口约定，因此它使用 `persist: false`，只输出日志。

Planner 只有在 Requirement 和 Architecture 都为 `confirmed` 时才会显式使用当前版本 `planning.plan.generate@3.0.0`；否则继续使用 `1.0.0`。`2.0.0` 与 `2.1.0` 保留用于兼容，不删除。

代码 Agent 只能输出协议定义的 JSON 动作，由后端 Zod 校验；Prompt 中关于路径/命令的说明只是约束提示，真正的权限、白名单、迭代上界和 Verification 均由程序逻辑强制执行。

## 版本管理规则

- Prompt ID 使用小写点分命名，例如 `planning.plan.generate`。
- 版本号使用 semver，例如 `1.0.0`、`1.1.0`。
- 同一 ID 的多个版本可以同时注册；渲染时不指定版本会自动选择最高版本。
- 可以显式指定版本：`renderPrompt(id, variables, version)`。
- 同一 ID + 版本重复注册会抛出 `PromptDefinitionError`，防止静默覆盖。

## 模板与变量校验

- 模板变量格式：`{{variableName}}`。
- 每个 Prompt 使用 Zod schema 校验调用方传入的变量。
- 定义时会检查：模板中使用的变量必须声明、声明的变量必须被使用、模板变量格式必须闭合。
- 渲染结果是 `{ id, version, messages, variables, renderedSummary }`，`messages` 可直接传给 `chatCompletion`。

## 调用记录

迁移 `server/migrations/004_prompt_usages.sql` 新增 `prompt_usages` 表：

| 字段 | 说明 |
|---|---|
| `id` | 自增主键 |
| `prompt_id` | Prompt 稳定 ID |
| `prompt_version` | 实际使用的版本 |
| `prompt_name` | Prompt 名称 |
| `rendered_summary` | 渲染后消息的短摘要（最多 240 字符） |
| `created_at` | UTC ISO 时间 |

`renderPromptForCall()` 默认写入 `prompt_usages`；写入失败只打印警告，不会阻断模型调用。

## 如何新增或修改 Prompt

1. 在 `server/src/modules/prompt/definitions.ts` 使用 `definePrompt()` 定义，提供 ID、版本、变量、Zod schema 和 system/user 模板。
2. 如需新版本，保留旧版本定义并使用新的版本号注册，不要原地改写旧版本的语义。
3. 业务代码只调用 `renderPromptForCall()` 或 `renderPrompt()`，不要再直接拼接 Prompt 字符串。
4. 在 `server/tests/prompt.test.ts` 增加渲染、校验和调用记录测试。

当前阶段不新增 Prompt 管理 API 或前端页面；后续阶段可在本模块之上增加查询和管理界面。

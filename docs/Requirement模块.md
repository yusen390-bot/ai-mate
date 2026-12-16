# AI Mate Requirement 需求分析模块（V1.1）

需求分析模块把项目目标转换为结构化需求，保存到 SQLite，并支持查看、手工编辑和确认。

## 结构化字段

| 字段 | 说明 |
|---|---|
| `goal` | 项目目标（来自项目，作为分析快照保存） |
| `functionalRequirements` | 功能需求，至少 1 条 |
| `constraints` | 约束条件，可为空 |
| `acceptanceCriteria` | 验收标准，至少 1 条 |
| `openQuestions` | 待确认问题，可为空 |

## 状态与来源

- `status = draft`：待确认；手工编辑或重新生成都会回到待确认。
- `status = confirmed`：用户已确认，并记录 `confirmed_at`。
- `source = model`：最近一次内容来自模型生成；`source = manual`：最近一次内容来自手工保存。
- `version`：内容版本；生成或手工保存时递增，确认状态变化不改变内容版本，供计划追溯使用。
- 模型生成时还会保存 `prompt_id`、`prompt_version`、`model`，用于追溯使用的 Prompt 版本。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/requirement` | 查看当前需求；没有时 `requirement: null` |
| POST | `/api/projects/:id/requirement/generate` | 调用模型分析项目目标，Zod 校验后保存为 `draft` |
| PUT | `/api/projects/:id/requirement` | 保存手工编辑后的结构化需求，状态重置为 `draft` |
| POST | `/api/projects/:id/requirement/confirm` | 确认需求，状态变为 `confirmed` |

所有新接口继续受现有 `/api` 访问密码中间件保护，错误响应使用统一的 `{ error: { code, message, details } }` 格式。

## 模型调用与校验

1. 使用 `requirement.analyze@1.0.0` Prompt 模板（变量：`goal`）。
2. `renderPromptForCall()` 会把 Prompt ID、版本、摘要写入 `prompt_usages`。
3. 模型输出经过 JSON 提取和 Zod 校验；不合法的内容返回 `422 REQUIREMENT_INVALID`，不会写入需求表。
4. 需求表由迁移 `server/migrations/005_project_requirements.sql` 新增；迁移 `007_plan_traceability.sql` 为旧数据增加默认版本 1 的 `version` 列。

## 前端

顶部导航增加「需求」标签页，可选择项目并：

- 生成 / 重新生成需求
- 逐行编辑功能需求、约束条件、验收标准和待确认问题
- 保存草稿
- 确认需求

编辑框使用“每行一条”的格式，保存时转换为字符串数组。

# AI Mate Architecture 架构设计模块（V1.1）

架构设计模块只基于**已确认的需求**生成结构化架构，并保存到 SQLite。

## 结构化字段

| 字段 | 说明 |
|---|---|
| `summary` | 架构概述 |
| `techStack` | 技术栈选型说明 |
| `modules` | 模块名与职责，采用模块化单体划分 |
| `dataModel` | 核心数据实体、字段与说明 |
| `api` | 关键接口（method / path / description） |
| `risks` | 主要风险与待验证点，可为空 |

## 状态、来源和版本

- `status = draft`：待确认；重新生成或手工保存都会回到待确认。
- `status = confirmed`：用户已确认，并记录 `confirmed_at`。
- `version`：每次生成或手工保存递增一次，从 1 开始。
- `source = model` / `manual`：最近一次内容的来源。
- 模型生成时保存 `prompt_id`、`prompt_version`、`model`，用于追溯。
- `requirement_id` 指向本次架构所依据的已确认需求。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/architecture` | 查看架构、需求状态和是否可生成 |
| POST | `/api/projects/:id/architecture/generate` | 基于已确认需求调用 AI 生成并保存架构草稿 |
| PUT | `/api/projects/:id/architecture` | 手工保存架构并递增版本 |
| POST | `/api/projects/:id/architecture/confirm` | 确认架构设计 |

未确认需求时，`generate` 和 `PUT` 返回 `409 REQUIREMENT_NOT_CONFIRMED`。

## 模型调用与校验

1. 使用 `architecture.design@1.0.0` Prompt 模板，变量为 `goal` 和 `requirementJson`。
2. `renderPromptForCall()` 会把 Prompt ID、版本和摘要写入 `prompt_usages`。
3. 模型输出经过 JSON 提取和 Zod 校验；不合法内容返回 `422 ARCHITECTURE_INVALID`，不写入架构表。
4. 架构表由迁移 `server/migrations/006_project_architectures.sql` 新增，不修改旧表。

## 前端

顶部导航增加「架构」标签页：

- 显示当前需求是否已确认；未确认时可跳转到「需求」页
- 生成 / 重新生成架构
- 查看架构概述、技术栈、模块、数据模型、API 和风险
- 确认架构设计

架构接口支持手工保存（`PUT`），当前前端以查看和生成为主，后续可增加完整的结构化编辑器。

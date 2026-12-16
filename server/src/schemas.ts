import { z } from 'zod';
import { ARCHITECTURE_API_METHODS, PROJECT_STATUSES, TASK_STATUSES, TASK_TOOLS } from '../../shared/types.ts';
import type { ProjectStatus, TaskStatus } from '../../shared/types.ts';

// 状态词表来自 shared/types.ts（与前端共用同一份定义）
export { PROJECT_STATUSES, TASK_STATUSES };
export type { ProjectStatus, TaskStatus };

export const projectStatusSchema = z.enum(PROJECT_STATUSES);
export const taskStatusSchema = z.enum(TASK_STATUSES);
export const taskToolSchema = z.enum(TASK_TOOLS);

// ---------- 基础字段 ----------
const titleField = z.string().trim().min(1, '标题不能为空').max(200, '标题最长 200 字');
const goalField = z.string().trim().min(1, '目标不能为空').max(2000, '目标最长 2000 字');
const idList = z.array(z.number().int().positive()).max(50, '依赖任务过多');

// ---------- 项目 ----------
export const createProjectSchema = z.object({
  title: titleField,
  goal: goalField,
});

export const updateProjectSchema = z.object({
  title: titleField.optional(),
  goal: goalField.optional(),
  status: projectStatusSchema.optional(),
});

// ---------- 任务 ----------
export const createTaskSchema = z.object({
  title: titleField,
  description: z.string().max(5000).default(''),
  status: taskStatusSchema.optional(),
  dependencies: idList.default([]),
  acceptanceCriteria: z.string().max(2000).default(''),
  requiresApproval: z.boolean().default(false),
  tool: taskToolSchema.default('auto'),
  orderIndex: z.number().int().min(0).optional(),
  planVersion: z.number().int().min(1).optional(),
  maxAttempts: z.number().int().min(1).max(10).optional(),
});

export const updateTaskSchema = z.object({
  title: titleField.optional(),
  description: z.string().max(5000).optional(),
  status: taskStatusSchema.optional(),
  dependencies: idList.optional(),
  acceptanceCriteria: z.string().max(2000).optional(),
  requiresApproval: z.boolean().optional(),
  tool: taskToolSchema.optional(),
  orderIndex: z.number().int().min(0).optional(),
  planVersion: z.number().int().min(1).optional(),
  maxAttempts: z.number().int().min(1).max(10).optional(),
});

// ---------- 路径参数 ----------
export const idParamSchema = z.object({ id: z.coerce.number().int().positive('id 必须是正整数') });
export const projectIdParamSchema = z.object({ projectId: z.coerce.number().int().positive('projectId 必须是正整数') });

// ---------- 模型自检 ----------
export const chatSchema = z.object({ message: z.string().trim().min(1, 'message 不能为空').max(4000) });


// ---------- Requirement（V1.1）----------
const requirementItemField = z.string().trim().min(1, '需求条目不能为空').max(1000, '单条需求最长 1000 字');

export const requirementFieldsSchema = z.object({
  functionalRequirements: z.array(requirementItemField).min(1, '至少包含 1 条功能需求').max(30, '功能需求最多 30 条'),
  constraints: z.array(requirementItemField).max(30, '约束条件最多 30 条').default([]),
  acceptanceCriteria: z.array(requirementItemField).min(1, '至少包含 1 条验收标准').max(30, '验收标准最多 30 条'),
  openQuestions: z.array(requirementItemField).max(30, '待确认问题最多 30 条').default([]),
});

export type RequirementFieldsInput = z.input<typeof requirementFieldsSchema>;


// ---------- Architecture（V1.1）----------
const architectureItemField = z.string().trim().min(1, '架构条目不能为空').max(1000, '单个架构条目最长 1000 字');

export const architectureModuleSchema = z.object({
  name: z.string().trim().min(1, '模块名不能为空').max(120, '模块名最长 120 字'),
  responsibility: z.string().trim().min(1, '模块职责不能为空').max(1000, '模块职责最长 1000 字'),
});

export const architectureDataModelSchema = z.object({
  name: z.string().trim().min(1, '数据实体名不能为空').max(120, '数据实体名最长 120 字'),
  fields: z.array(z.string().trim().min(1, '字段说明不能为空').max(300, '单条字段说明最长 300 字')).min(1, '至少包含 1 个字段').max(50, '字段最多 50 个'),
  description: z.string().trim().max(1000, '实体说明最长 1000 字').default(''),
});

export const architectureApiEndpointSchema = z.object({
  method: z.enum(ARCHITECTURE_API_METHODS),
  path: z.string().trim().min(1, '接口路径不能为空').max(300, '接口路径最长 300 字'),
  description: z.string().trim().min(1, '接口说明不能为空').max(1000, '接口说明最长 1000 字'),
});

export const architectureFieldsSchema = z.object({
  summary: z.string().trim().min(1, '架构摘要不能为空').max(2000, '架构摘要最长 2000 字'),
  techStack: z.array(architectureItemField).min(1, '至少包含 1 条技术栈说明').max(20, '技术栈最多 20 条'),
  modules: z.array(architectureModuleSchema).min(1, '至少包含 1 个模块').max(30, '模块最多 30 个'),
  dataModel: z.array(architectureDataModelSchema).min(1, '至少包含 1 个数据实体').max(30, '数据实体最多 30 个'),
  api: z.array(architectureApiEndpointSchema).min(1, '至少包含 1 个接口').max(50, '接口最多 50 个'),
  risks: z.array(architectureItemField).max(30, '风险最多 30 条').default([]),
});

export type ArchitectureFieldsInput = z.input<typeof architectureFieldsSchema>;

// 注意：用 z.input 而不是 z.infer —— 带 .default() 的字段在调用方可以省略，
// 默认值由 validate 中间件（API 入口）或 db 层补齐。
export type CreateProjectInput = z.input<typeof createProjectSchema>;
export type UpdateProjectInput = z.input<typeof updateProjectSchema>;
export type CreateTaskInput = z.input<typeof createTaskSchema>;
export type UpdateTaskInput = z.input<typeof updateTaskSchema>;
// ---------- 计划（W2）----------
const refField = z.string().trim().regex(/^t\d+$/, 'ref 必须形如 t1、t2');

export const planTaskDraftSchema = z.object({
  ref: refField,
  title: titleField,
  description: z.string().max(2000).default(''),
  acceptanceCriteria: z
    .string()
    .trim()
    .min(1, '每个任务必须有可验证的完成标准')
    .max(2000, '完成标准最长 2000 字'),
  requiresApproval: z.boolean().default(false),
  tool: taskToolSchema.default('auto'),
  dependsOn: z.array(refField).max(20, '单个任务依赖过多').default([]),
});

export const planDraftSchema = z.object({
  summary: z.string().trim().min(1, '计划摘要不能为空').max(2000),
  tasks: z.array(planTaskDraftSchema).min(1, '计划至少要有一个任务').max(20, '任务最多 20 个'),
});

export type PlanDraftInput = z.input<typeof planDraftSchema>;
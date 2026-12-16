-- 007_plan_traceability: Requirement → Architecture → Plan → Task 追溯
-- 所有变更均为新增可空列或带默认值的列，兼容旧数据。

-- Requirement 当前只有一条记录；增加内容版本号，内容保存时递增
ALTER TABLE project_requirements ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- 计划版本记录其使用的需求/架构版本、Prompt 信息和生成快照
ALTER TABLE plan_versions ADD COLUMN requirement_id INTEGER;
ALTER TABLE plan_versions ADD COLUMN requirement_version INTEGER;
ALTER TABLE plan_versions ADD COLUMN architecture_id INTEGER;
ALTER TABLE plan_versions ADD COLUMN architecture_version INTEGER;
ALTER TABLE plan_versions ADD COLUMN prompt_id TEXT;
ALTER TABLE plan_versions ADD COLUMN prompt_version TEXT;
ALTER TABLE plan_versions ADD COLUMN model TEXT;
ALTER TABLE plan_versions ADD COLUMN requirement_snapshot TEXT;
ALTER TABLE plan_versions ADD COLUMN architecture_snapshot TEXT;

-- 任务级追溯：需求功能条目（F1/F2…）、需求验收标准（A1/A2…）、架构模块名称
ALTER TABLE tasks ADD COLUMN requirement_refs TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN acceptance_criteria_refs TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN architecture_modules TEXT NOT NULL DEFAULT '[]';

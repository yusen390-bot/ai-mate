/**
 * 文件说明：最终交付服务：生成架构、数据库、API、环境、测试、验证、问题和部署文档并提交 Git。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  Architecture,
  DeliveryDocInfo,
  DeliveryReportInfo,
  Project,
  ProjectStatus,
  Requirement,
} from '../../../../shared/types.ts';
import {
  addArtifact,
  getPlan,
  getProject,
  getDb,
  listArtifacts,
  listProjectRuns,
  listTasks,
} from '../../db.ts';
import { getArchitecture } from '../architecture/index.ts';
import { getRequirement } from '../requirement/index.ts';
import {
  getProjectBudgetSummary,
  listAgentModelCalls,
} from '../agent/repository.ts';
import { listBrowserChecks } from '../browser/repository.ts';
import {
  listCommandRuns,
  listFileChanges,
  listVerificationResults,
  recordFileChange,
} from '../execution/repository.ts';
import {
  commitWorkspaceChanges,
  getWorkspaceGitStatus,
  getWorkspaceHeadCommit,
  listWorkspaceGitLog,
} from '../git/gitService.ts';
import { getOrCreateWorkspace, readTextFile, writeTextFile, type Workspace } from '../workspace/workspaceManager.ts';
import { analyzeWorkspaceDatabase } from './databaseInspector.ts';

type DeliveryDoc = {
  key: string;
  title: string;
  filename: string;
  artifactType: string;
  content: string;
};

function list(items: unknown[] | undefined, empty = '（暂无）'): string {
  const values = (items ?? []).map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).filter(Boolean);
  return values.length ? values.map((item) => '- ' + item).join('\n') : empty;
}

function codeBlock(text: string, lang = 'text'): string {
  const fence = String.fromCharCode(96).repeat(3);
  return fence + lang + '\n' + text.replaceAll(fence, '` ` `') + '\n' + fence;
}

function architectureDoc(project: Project, architecture: Architecture | null, requirement: Requirement | null): string {
  return [
    '# 项目架构文档',
    '',
    `- 项目：#${project.id} ${project.title}`,
    `- 生成时间：${new Date().toISOString()}`,
    '',
    '## 项目目标',
    project.goal,
    '',
    '## 架构摘要',
    architecture?.summary ?? '尚未形成已保存的 Architecture。',
    '',
    '## 技术栈',
    list(architecture?.techStack),
    '',
    '## 模块划分',
    architecture?.modules.length
      ? architecture.modules.map((module) => `### ${module.name}\n\n${module.responsibility}`).join('\n\n')
      : '（暂无）',
    '',
    '## 风险',
    list(architecture?.risks),
    '',
    '## 需求约束与验收标准',
    list(requirement?.constraints),
    '',
    list(requirement?.acceptanceCriteria),
    '',
  ].join('\n');
}

function databaseDoc(project: Project, architecture: Architecture | null, workspace: Workspace): string {
  const analysis = analyzeWorkspaceDatabase(workspace);
  const modelLines = (architecture?.dataModel ?? []).map(
    (entity) => `### ${entity.name}\n\n${entity.description || '（无说明）'}\n\n字段：\n${list(entity.fields)}`,
  );
  const tables = analysis.tables.map(
    (table) => `### ${table.name}\n\n${list(table.columns)}`,
  );
  return [
    '# 数据库设计文档',
    '',
    `- 项目：#${project.id} ${project.title}`,
    `- 分析结论：${analysis.summary}`,
    `- 数据库相关依赖：${analysis.databaseLibraries.length ? analysis.databaseLibraries.join('、') : '（未检测到第三方数据库包）'}`,
    '',
    '## 架构数据模型',
    modelLines.length ? modelLines.join('\n\n') : '（Architecture 中暂无数据模型）',
    '',
    '## 迁移历史与代码结构',
    '迁移文件是数据库版本历史的一部分，并同时纳入项目 Git 版本管理。',
    '',
    list(analysis.migrationFiles),
    '',
    '## 从迁移文件识别的表结构',
    tables.length ? tables.join('\n\n') : '（尚未识别到 CREATE TABLE 迁移）',
    '',
    '## 数据安全约束',
    '- Agent 不允许直接读取 .env 或真实生产数据库凭证。',
    '- 数据库迁移文件属于受保护文件，修改需要人工审批。',
    '- 项目脚本运行在过滤后的子进程环境中，不继承应用密钥。',
    '- 当前宿主执行不是操作系统级沙箱；生产数据库操作必须由用户在独立安全环境完成。',
    '',
  ].join('\n');
}

function apiDoc(project: Project, architecture: Architecture | null, requirement: Requirement | null): string {
  const endpoints = architecture?.api.length
    ? architecture.api.map(
        (endpoint) => `### ${endpoint.method} ${endpoint.path}\n\n${endpoint.description}`,
      ).join('\n\n')
    : 'Architecture 中尚未定义 API 端点。';
  return [
    '# API 文档',
    '',
    `- 项目：#${project.id} ${project.title}`,
    '',
    '## 已设计接口',
    endpoints,
    '',
    '## 需求验收约束',
    list(requirement?.acceptanceCriteria),
    '',
    '## 错误与安全约定',
    '- 所有接口输入应在服务端使用 Zod 或其他结构化校验。',
    '- 错误响应建议保持 `{ error: { code, message, details? } }` 结构。',
    '- 权限判断必须在服务端执行，不能只依赖前端隐藏按钮。',
    '- API 密钥和访问密码不得通过接口返回给浏览器。',
    '',
  ].join('\n');
}

function environmentDoc(workspace: Workspace, projectId: number): string {
  let example = '';
  try {
    example = readTextFile(workspace, '.env.example');
  } catch {
    example = '（项目中未发现 .env.example，请根据实际技术栈补充环境变量模板）';
  }
  const budget = getProjectBudgetSummary(projectId);
  return [
    '# 环境配置说明',
    '',
    '## 项目环境变量模板',
    codeBlock(example, 'ini'),
    '',
    '## AI Mate 执行预算与测试范围',
    codeBlock(
      JSON.stringify(
        {
          trusted: budget.settings.trusted,
          browserVerification: budget.settings.browserVerification,
          reviewerEnabled: budget.settings.reviewerEnabled,
          maxModelCalls: budget.settings.maxModelCalls,
          maxTokens: budget.settings.maxTokens,
          maxEstimatedCostUsd: budget.settings.maxEstimatedCostUsd,
          browserAllowedOrigins: budget.settings.browserAllowedOrigins,
          browserDevPort: budget.settings.browserDevPort,
        },
        null,
        2,
      ),
      'json',
    ),
    '',
    '## 安全说明',
    '- `.env`、密钥文件、数据库文件和依赖目录不会提交到项目 Git。',
    '- 不要把真实生产密钥交给模型或写入源代码。',
    '- 浏览器验证只允许本机授权来源，外部请求会被阻止并记录。',
    '',
  ].join('\n');
}

function installRunDoc(workspace: Workspace): string {
  let scripts: Record<string, string> = {};
  try {
    const pkg = JSON.parse(readTextFile(workspace, 'package.json')) as { scripts?: Record<string, string> };
    scripts = pkg.scripts ?? {};
  } catch {
    /* ignore */
  }
  const scriptLines = Object.entries(scripts).map(([name, command]) => `- \`npm run ${name}\`：${command}`).join('\n');
  return [
    '# 安装与启动说明',
    '',
    '## 可用 npm 脚本',
    scriptLines || '（未识别到 package.json scripts）',
    '',
    '## 通用步骤',
    codeBlock('npm install\nnpm run build\nnpm test\nnpm run dev', 'powershell'),
    '',
    '如果项目没有 build 或 test 脚本，请以实际 package.json 为准。',
    '',
    '## 运行要求',
    '- 使用项目声明的 Node.js 版本。',
    '- 先复制 `.env.example` 为 `.env`，再填写本地配置；不要提交 `.env`。',
    '- 运行前确认项目处于可信 Workspace，并检查 AI Mate 执行预算与允许的浏览器测试来源。',
    '',
  ].join('\n');
}

function testReport(projectId: number): string {
  const runs = listProjectRuns(projectId, 100);
  const commands = listCommandRuns(projectId, 100);
  const modelCalls = listAgentModelCalls(projectId, 100);
  const commandLines = commands.length
    ? commands.map(
        (command) =>
          `- ${command.command}：status=${command.status}，exit=${String(command.exitCode)}，耗时=${command.durationMs ?? 0}ms` +
          (command.timedOut ? '，已超时' : '') +
          (command.truncated ? '，输出已截断' : ''),
      ).join('\n')
    : '（尚未执行项目命令）';
  const runLines = runs.length
    ? runs.map((run) => `- Run #${run.id} ${run.taskTitle} 第 ${run.attempt} 次：${run.status}${run.error ? ' - ' + run.error : ''}`).join('\n')
    : '（尚无任务运行记录）';
  return [
    '# 自动化测试报告',
    '',
    `- 生成时间：${new Date().toISOString()}`,
    `- 项目任务运行记录：${runs.length} 条`,
    `- 受控命令记录：${commands.length} 条`,
    `- 模型调用记录：${modelCalls.length} 条`,
    '',
    '## 命令执行',
    commandLines,
    '',
    '## 任务运行记录',
    runLines,
    '',
    '## 说明',
    '命令失败、超时或输出截断会按原样记录；报告不会把失败命令改写成通过。',
    '',
  ].join('\n');
}

function verificationReport(projectId: number): string {
  const verifications = listVerificationResults(projectId, 50);
  const browserChecks = listBrowserChecks(projectId, 50);
  const verificationLines = verifications.length
    ? verifications
        .map((item) => {
          const checks = item.checks
            .map((check) => {
              const value = check as { name?: string; passed?: boolean; message?: string };
              return `  - [${value.passed ? '通过' : '失败'}] ${value.name ?? 'check'}：${value.message ?? ''}`;
            })
            .join('\n');
          return `### Verification #${item.id} - ${item.passed ? '通过' : '未通过'}\n\n${item.summary}\n\n${checks}`;
        })
        .join('\n\n')
    : '（尚无 Verification 记录）';
  const browserLines = browserChecks.length
    ? browserChecks
        .map(
          (check) =>
            `- Browser #${check.id}：${check.status}，${check.title || check.url}，${check.interactions.length} 个交互，${check.screenshots.length} 张截图，耗时 ${check.durationMs}ms`,
        )
        .join('\n')
    : '（尚无浏览器验证记录）';
  return [
    '# Verification 报告',
    '',
    `- 生成时间：${new Date().toISOString()}`,
    '',
    '## 代码与命令验证',
    verificationLines,
    '',
    '## 浏览器验证',
    browserLines,
    '',
  ].join('\n');
}

function knownIssuesDoc(projectId: number, requirement: Requirement | null, architecture: Architecture | null): string {
  const tasks = listTasks(projectId);
  const failedTasks = tasks.filter((task) => task.status === 'failed' || task.status === 'cancelled');
  const failedVerifications = listVerificationResults(projectId, 50).filter((item) => !item.passed);
  const failedBrowsers = listBrowserChecks(projectId, 50).filter((item) => item.status === 'failed');
  const budget = getProjectBudgetSummary(projectId);
  const lines: string[] = [];
  for (const task of failedTasks) lines.push(`- 任务 #${task.id}「${task.title}」状态为 ${task.status}：${task.lastError || '无错误详情'}`);
  for (const item of failedVerifications.slice(0, 10)) lines.push(`- Verification #${item.id} 未通过：${item.summary}`);
  for (const item of failedBrowsers.slice(0, 10)) lines.push(`- 浏览器检查 #${item.id} 未通过：${item.checks.filter((c) => !c.passed).map((c) => c.message).join('；')}`);
  for (const risk of architecture?.risks ?? []) lines.push(`- 架构风险：${risk}`);
  for (const question of requirement?.openQuestions ?? []) lines.push(`- 待确认问题：${question}`);
  lines.push(`- 安全边界：命令执行采用宿主最小权限和可信项目开关，不是操作系统级沙箱；未授权真实生产数据库操作未执行。`);
  if (budget.usage.modelCalls >= budget.settings.maxModelCalls) lines.push('- 已触发模型调用次数预算上限，后续执行需用户提高预算或明确重试。');
  return ['# 已知问题清单', '', ...(lines.length ? lines : ['- 当前未发现已知阻塞问题。']), ''].join('\n');
}

function deploymentDoc(project: Project, workspace: Workspace): string {
  const hasDocker = fs.existsSync(path.join(workspace.root, 'Dockerfile'));
  return [
    '# 部署指南',
    '',
    `- 项目：#${project.id} ${project.title}`,
    '- 部署前请确保项目 `.env.example`、启动脚本和数据库迁移已检查。',
    '',
    '## 本机部署',
    codeBlock('npm install\nnpm run build\nnpm start', 'powershell'),
    '',
    '## 容器部署',
    hasDocker
      ? 'Workspace 中存在 Dockerfile，可在项目目录执行：\n\n' + codeBlock('docker build -t project-app .\ndocker run --rm -p 3000:3000 --env-file .env project-app', 'powershell')
      : 'Workspace 中未检测到 Dockerfile。上线前应补充容器化配置、非 root 运行用户、只读文件系统和健康检查。',
    '',
    '## 安全与持久化',
    '- 不要把 `.env`、API Key 或真实生产数据库凭据提交到 Git 或镜像。',
    '- 挂载持久卷保存业务数据库和必要文件。',
    '- 配置 HTTPS、访问认证、最小权限账号、日志与备份。',
    '- AI Mate 宿主命令执行不是安全沙箱；不要用当前 Windows 用户权限直接运行不可信项目。',
    '',
  ].join('\n');
}

function summaryDoc(
  project: Project,
  requirement: Requirement | null,
  architecture: Architecture | null,
  docs: DeliveryDoc[],
  gitCommit: string | null,
): string {
  const tasks = listTasks(project.id);
  const commands = listCommandRuns(project.id, 100);
  const verifications = listVerificationResults(project.id, 50);
  const browsers = listBrowserChecks(project.id, 50);
  const budget = getProjectBudgetSummary(project.id);
  return [
    '# 最终交付报告',
    '',
    `- 项目：#${project.id} ${project.title}`,
    `- 项目目标：${project.goal}`,
    `- 项目状态：${project.status}`,
    `- 当前 Git 提交：${gitCommit ?? '（无）'}`,
    `- 需求版本：${requirement ? 'v' + requirement.version + ' / ' + requirement.status : '（无）'}`,
    `- 架构版本：${architecture ? 'v' + architecture.version + ' / ' + architecture.status : '（无）'}`,
    '',
    '## 交付结论',
    `- 任务完成：${tasks.filter((task) => task.status === 'succeeded').length}/${tasks.length}`,
    `- 命令执行：${commands.filter((item) => item.status === 'succeeded').length}/${commands.length} 通过`,
    `- Verification：${verifications.filter((item) => item.passed).length}/${verifications.length} 通过`,
    `- 浏览器验证：${browsers.filter((item) => item.status === 'passed').length}/${browsers.length} 通过`,
    `- 模型调用：${budget.usage.modelCalls} 次，Token ${budget.usage.totalTokens}，估算成本 $${budget.usage.estimatedCostUsd.toFixed(4)}`,
    '',
    '## 交付文档',
    ...docs.map((doc, index) => `${index + 1}. [${doc.title}](docs/ai-mate-delivery/${doc.filename})`),
    '',
    '## 验收提示',
    '- 本报告只陈述系统实际记录；命令失败、浏览器失败和待确认问题会保留在“已知问题清单”中。',
    '- 任何真实生产数据、外部账号或系统级沙箱权限仍需用户明确授权。',
    '',
  ].join('\n');
}

export function getDeliveryReport(projectId: number): DeliveryReportInfo | null {
  const row = getDb()
    .prepare('SELECT * FROM delivery_reports WHERE project_id = ?')
    .get(projectId) as
    | { project_id: number; git_commit: string | null; summary: string; docs_json: string; generated_at: string }
    | undefined;
  if (!row) return null;
  let docs: DeliveryDocInfo[] = [];
  try {
    const parsed = JSON.parse(row.docs_json);
    if (Array.isArray(parsed)) docs = parsed as DeliveryDocInfo[];
  } catch {
    docs = [];
  }
  return {
    projectId: row.project_id,
    gitCommit: row.git_commit,
    summary: row.summary,
    docs,
    generatedAt: row.generated_at,
  };
}

// 汇总数据库、Git、测试、浏览器和预算的真实记录生成交付文档，不写入占位结论。
export async function generateProjectDelivery(projectId: number, options: { statusOverride?: ProjectStatus } = {}): Promise<DeliveryReportInfo> {
  const storedProject = getProject(projectId);
  if (!storedProject) throw new Error('项目不存在');
  const project: Project = { ...storedProject, status: options.statusOverride ?? storedProject.status };
  const workspace = getOrCreateWorkspace(projectId);
  const requirement = getRequirement(projectId);
  const architecture = getArchitecture(projectId);
  const tasks = listTasks(projectId);

  const docs: DeliveryDoc[] = [
    { key: 'architecture', title: '架构文档', filename: 'architecture.md', artifactType: 'delivery_architecture', content: architectureDoc(project, architecture, requirement) },
    { key: 'database', title: '数据库设计', filename: 'database.md', artifactType: 'delivery_database', content: databaseDoc(project, architecture, workspace) },
    { key: 'api', title: 'API 文档', filename: 'api.md', artifactType: 'delivery_api', content: apiDoc(project, architecture, requirement) },
    { key: 'environment', title: '环境配置', filename: 'environment.md', artifactType: 'delivery_environment', content: environmentDoc(workspace, projectId) },
    { key: 'install', title: '安装与启动', filename: 'install-and-run.md', artifactType: 'delivery_install', content: installRunDoc(workspace) },
    { key: 'tests', title: '自动化测试报告', filename: 'test-report.md', artifactType: 'delivery_tests', content: testReport(projectId) },
    { key: 'verification', title: 'Verification 报告', filename: 'verification-report.md', artifactType: 'delivery_verification', content: verificationReport(projectId) },
    { key: 'issues', title: '已知问题清单', filename: 'known-issues.md', artifactType: 'delivery_issues', content: knownIssuesDoc(projectId, requirement, architecture) },
    { key: 'deployment', title: '部署指南', filename: 'deployment.md', artifactType: 'delivery_deployment', content: deploymentDoc(project, workspace) },
  ];

  const docsWithSummary = (gitCommit: string | null): DeliveryDoc[] => [
    ...docs,
    {
      key: 'summary',
      title: '最终交付报告',
      filename: 'delivery-summary.md',
      artifactType: 'delivery_summary',
      content: summaryDoc(project, requirement, architecture, docs, gitCommit),
    },
  ];

  // 先写入文档（摘要中的 Git 提交在提交后回填）
  for (const doc of docsWithSummary(null)) {
    const pathValue = 'docs/ai-mate-delivery/' + doc.filename;
    const change = writeTextFile(workspace, pathValue, doc.content, { mustExist: false });
    if (change.beforeContent !== change.afterContent) {
      recordFileChange({
        projectId,
        path: change.path,
        changeType: change.changeType,
        beforeContent: change.beforeContent,
        afterContent: change.afterContent,
        diff: change.diff,
      });
    }
  }

  const gitCommit = await commitWorkspaceChanges(workspace, {
    actor: 'system',
    message: 'docs: generate AI Mate final delivery package',
  });
  const head = gitCommit?.commitHash ?? (await getWorkspaceHeadCommit(workspace));

  // 提交后用真实提交号更新摘要，再提交一次小更新
  const finalDocs = docsWithSummary(head);
  const summaryChange = writeTextFile(workspace, 'docs/ai-mate-delivery/delivery-summary.md', finalDocs[finalDocs.length - 1].content, {
    mustExist: true,
  });
  if (summaryChange.beforeContent !== summaryChange.afterContent) {
    recordFileChange({
      projectId,
      path: summaryChange.path,
      changeType: summaryChange.changeType,
      beforeContent: summaryChange.beforeContent,
      afterContent: summaryChange.afterContent,
      diff: summaryChange.diff,
    });
    await commitWorkspaceChanges(workspace, {
      actor: 'system',
      message: 'docs: record final delivery commit',
    });
  }
  const finalHead = await getWorkspaceHeadCommit(workspace);

  getDb().prepare("DELETE FROM artifacts WHERE project_id = ? AND type LIKE 'delivery_%'").run(projectId);
  const artifactTaskId = tasks[tasks.length - 1]?.id ?? null;
  const docInfos: DeliveryDocInfo[] = [];
  for (const doc of finalDocs) {
    let artifactId: number | null = null;
    if (artifactTaskId !== null) {
      artifactId = addArtifact({
        taskId: artifactTaskId,
        projectId,
        type: doc.artifactType,
        name: doc.filename,
        content: doc.content,
      });
    }
    docInfos.push({
      key: doc.key,
      title: doc.title,
      artifactId,
      artifactType: doc.artifactType,
      name: doc.filename,
      path: 'docs/ai-mate-delivery/' + doc.filename,
      size: Buffer.byteLength(doc.content, 'utf8'),
    });
  }
  const tasksDone = tasks.filter((task) => task.status === 'succeeded').length;
  const summary = `最终交付包已生成：${docInfos.length} 份文档，${tasksDone}/${tasks.length} 个任务已完成，Git ${finalHead?.slice(0, 8) ?? '未初始化'}`;
  const generatedAt = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO delivery_reports (project_id, git_commit, summary, docs_json, generated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET
         git_commit = excluded.git_commit,
         summary = excluded.summary,
         docs_json = excluded.docs_json,
         generated_at = excluded.generated_at`,
    )
    .run(projectId, finalHead, summary, JSON.stringify(docInfos), generatedAt);

  return { projectId, gitCommit: finalHead, summary, docs: docInfos, generatedAt };
}

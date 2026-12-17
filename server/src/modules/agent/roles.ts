/**
 * 文件说明：Agent 角色推断：按任务内容选择 Developer、Database、Tester、Debugger 或 Reviewer。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type { AgentRole, Task } from '../../../../shared/types.ts';

export function inferAgentRole(task: Task): AgentRole {
  const title = task.title.toLowerCase();
  const text = `${task.title} ${task.description} ${task.acceptanceCriteria}`.toLowerCase();
  // 全栈/网站类任务即使包含数据库实现，也由 Developer 统一完成；纯数据库/迁移任务才交给 Database Agent。
  if (
    /(数据库|数据模型|表结构|迁移|migration|schema|sqlite|prisma|建表)/i.test(title) &&
    !/(全栈|网站|前端|页面|api|后端|应用|平台|系统)/i.test(title)
  ) {
    return 'database';
  }
  if (/(修复|调试|排查|bug|debug|报错|错误分析|失败原因)/i.test(text)) return 'debugger';
  if (/(代码审查|审查代码|质量检查|review)/i.test(title)) return 'reviewer';
  if (task.tool === 'test' || /(单元测试|自动化测试|浏览器验证|端到端|验收测试|test suite|playwright)/i.test(title)) return 'tester';
  return 'developer';
}

export function roleLabel(role: AgentRole): string {
  const labels: Record<AgentRole, string> = {
    planner: '规划 Agent',
    developer: '开发 Agent',
    database: '数据库 Agent',
    tester: '测试 Agent',
    reviewer: '审查 Agent',
    debugger: '调试 Agent',
  };
  return labels[role];
}

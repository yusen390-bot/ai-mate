/**
 * 文件说明：启动恢复服务：调用中断任务恢复策略并输出恢复数量。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { interruptRunningTasks } from '../db.ts';

/**
 * 启动时恢复策略：
 * running 任务可能已经产生外部副作用，不盲目重跑，统一转 needs_review 等人工确认。
 */
export function recoverOnStartup(): { changed: number; message: string } {
  const changed = interruptRunningTasks();
  const message =
    changed > 0
      ? `检测到 ${changed} 条中断的执行记录，已转为 needs_review 等待人工确认`
      : '没有需要恢复的中断任务';
  console.log(`启动恢复：${message}`);
  return { changed, message };
}
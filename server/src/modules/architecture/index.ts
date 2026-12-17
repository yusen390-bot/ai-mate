/**
 * 文件说明：Architecture 模块统一出口：导出分析、仓库读写和确认函数。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
export { analyzeArchitecture, parseArchitectureOutput } from './analysis.ts';
export type { ArchitectureAnalysisResult } from './analysis.ts';
export {
  confirmArchitecture,
  getArchitecture,
  saveGeneratedArchitecture,
  saveManualArchitecture,
} from './repository.ts';
export type { ArchitectureGenerationMeta } from './repository.ts';

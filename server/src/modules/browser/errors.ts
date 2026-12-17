/**
 * 文件说明：浏览器模块错误类型：统一携带错误码、HTTP 状态和诊断详情。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
export class BrowserError extends Error {
  code: string;
  status: number;
  details?: unknown;
  constructor(code: string, message: string, status = 400, details?: unknown) {
    super(message);
    this.name = 'BrowserError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

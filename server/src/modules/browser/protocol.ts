/**
 * 文件说明：浏览器动作协议：使用 Zod 定义 goto/click/fill/press/expect/screenshot 等受控步骤。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { z } from 'zod';

const selector = z.string().trim().min(1).max(500);
const pathValue = z.string().trim().min(1).max(1000);
const shortText = z.string().trim().min(1).max(1000);

export const browserStepSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('goto'), path: pathValue }),
  z.object({ action: z.literal('click'), selector }),
  z.object({ action: z.literal('fill'), selector, value: z.string().max(5000) }),
  z.object({ action: z.literal('press'), selector, key: z.string().trim().min(1).max(50) }),
  z.object({ action: z.literal('expectText'), selector: z.string().trim().max(500).optional(), text: shortText }),
  z.object({ action: z.literal('expectVisible'), selector }),
  z.object({ action: z.literal('screenshot'), name: z.string().trim().max(80).optional() }),
]);

export type BrowserStep = z.infer<typeof browserStepSchema>;

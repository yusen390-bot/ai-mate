import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_PORT = 3001;
export const DEFAULT_MODEL_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_MODEL_NAME = 'gpt-4o-mini';
export const DEFAULT_MODEL_TIMEOUT_MS = 60000;

const emptyToUndefined = (value: unknown): unknown => {
  if (typeof value === 'string' && value.trim() === '') return undefined;
  return value;
};

const portSchema = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(65535).default(DEFAULT_PORT),
);

const modelBaseUrlSchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .url()
    .refine((value) => /^https?:\/\//i.test(value))
    .default(DEFAULT_MODEL_BASE_URL),
);

const modelNameSchema = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(1).default(DEFAULT_MODEL_NAME),
);

const timeoutSchema = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().positive().max(2_147_483_647).optional(),
);

const dbFileSchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .refine((value) => !value.includes('\0'))
    .default(''),
);

const optionalStringSchema = z.preprocess(emptyToUndefined, z.string().default(''));

/** 启动校验：所有变量均可缺省，但一旦填写就必须格式正确（MODEL_API_KEY 允许留空） */
export const envSchema = z.object({
  PORT: portSchema,
  MODEL_BASE_URL: modelBaseUrlSchema,
  MODEL_API_KEY: optionalStringSchema,
  MODEL_NAME: modelNameSchema,
  MODEL_TIMEOUT_MS: timeoutSchema,
  MODEL_TIMEOUT: timeoutSchema,
  DB_FILE: dbFileSchema,
  APP_PASSWORD: optionalStringSchema,
  GITHUB_TOKEN: optionalStringSchema,
});

export type EnvConfig = z.infer<typeof envSchema>;

const FIELD_HINTS: Record<string, string> = {
  PORT: '必须是 1~65535 的整数（默认 3001）',
  MODEL_BASE_URL: '必须是合法的 http:// 或 https:// 地址（默认 https://api.openai.com/v1）',
  MODEL_API_KEY: '必须是字符串；本地开发可以留空',
  MODEL_NAME: '不能为空（默认 gpt-4o-mini）',
  MODEL_TIMEOUT_MS: '必须是正整数，单位为毫秒（默认 60000）',
  MODEL_TIMEOUT: '必须是正整数，单位为毫秒（兼容别名）',
  DB_FILE: '必须是文件路径、:memory: 或 file: URI，且不能包含空字符',
  APP_PASSWORD: '必须是字符串（可选）',
  GITHUB_TOKEN: '必须是字符串（可选）',
};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function validateEnv(input: NodeJS.ProcessEnv = process.env): EnvConfig {
  const result = envSchema.safeParse(input);
  if (result.success) return result.data;

  const details = result.error.issues.map((issue) => {
    const field = String(issue.path[0] ?? 'ENV');
    return `  - ${field}: ${FIELD_HINTS[field] ?? issue.message}`;
  });

  throw new ConfigError(
    ['环境变量配置错误：', ...details, '请检查项目根目录 .env（可参考 .env.example）。'].join('\n'),
  );
}

function readEnv(key: string): string {
  return (process.env[key] ?? '').trim();
}

export function getModelTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.MODEL_TIMEOUT_MS ?? '').trim() || (env.MODEL_TIMEOUT ?? '').trim();
  return raw === '' ? DEFAULT_MODEL_TIMEOUT_MS : Number(raw);
}

export function getDbFile(): string {
  const raw = readEnv('DB_FILE');
  if (raw === '') return path.join(here, '..', 'data', 'ai-mate.db');
  if (raw === ':memory:' || raw.startsWith('file:')) return raw;
  return path.resolve(raw);
}

/** 模型配置用 getter 读取：测试里可以临时改环境变量验证失败兜底 */
export const config = {
  get port(): number {
    return Number(readEnv('PORT') || DEFAULT_PORT);
  },
  model: {
    get baseUrl(): string {
      return (readEnv('MODEL_BASE_URL') || DEFAULT_MODEL_BASE_URL).replace(/\/+$/, '');
    },
    get apiKey(): string {
      return process.env.MODEL_API_KEY ?? '';
    },
    get name(): string {
      return readEnv('MODEL_NAME') || DEFAULT_MODEL_NAME;
    },
    get timeoutMs(): number {
      return getModelTimeoutMs();
    },
  },
};

export function isModelConfigured(): boolean {
  return config.model.apiKey.trim().length > 0;
}

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  DEFAULT_MODEL_BASE_URL,
  DEFAULT_MODEL_NAME,
  DEFAULT_MODEL_TIMEOUT_MS,
  DEFAULT_PORT,
  getModelTimeoutMs,
  validateEnv,
} from '../src/config.ts';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('环境变量启动校验（Zod）', () => {
  it('全部省略时使用默认值，MODEL_API_KEY 允许为空', () => {
    const parsed = validateEnv({});
    expect(parsed.PORT).toBe(DEFAULT_PORT);
    expect(parsed.MODEL_BASE_URL).toBe(DEFAULT_MODEL_BASE_URL);
    expect(parsed.MODEL_API_KEY).toBe('');
    expect(parsed.MODEL_NAME).toBe(DEFAULT_MODEL_NAME);
    expect(parsed.DB_FILE).toBe('');
    expect(getModelTimeoutMs({})).toBe(DEFAULT_MODEL_TIMEOUT_MS);
  });

  it('接受合法 PORT / URL / 超时 / 数据库配置并做类型转换', () => {
    const parsed = validateEnv({
      PORT: '4000',
      MODEL_BASE_URL: 'http://localhost:11434/v1/',
      MODEL_API_KEY: 'local-key',
      MODEL_NAME: 'qwen-plus',
      MODEL_TIMEOUT_MS: '70000',
      DB_FILE: ':memory:',
      APP_PASSWORD: 'secret',
    });

    expect(parsed.PORT).toBe(4000);
    expect(parsed.MODEL_BASE_URL).toBe('http://localhost:11434/v1/');
    expect(parsed.MODEL_API_KEY).toBe('local-key');
    expect(parsed.MODEL_NAME).toBe('qwen-plus');
    expect(parsed.MODEL_TIMEOUT_MS).toBe(70000);
    expect(parsed.DB_FILE).toBe(':memory:');
    expect(parsed.APP_PASSWORD).toBe('secret');
  });

  it('兼容 MODEL_TIMEOUT，且 MODEL_TIMEOUT_MS 优先', () => {
    expect(() => validateEnv({ MODEL_TIMEOUT: '4500' })).not.toThrow();
    expect(getModelTimeoutMs({ MODEL_TIMEOUT: '4500' })).toBe(4500);
    expect(getModelTimeoutMs({ MODEL_TIMEOUT_MS: '7000', MODEL_TIMEOUT: '4500' })).toBe(7000);
  });

  it('多个格式错误一次性列出字段，且不回显敏感值', () => {
    let caught: unknown;
    try {
      validateEnv({
        PORT: 'abc',
        MODEL_BASE_URL: 'ftp://example.com/v1',
        MODEL_API_KEY: 'sk-should-not-print',
        MODEL_TIMEOUT_MS: '0',
        DB_FILE: 'bad\0path',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConfigError);
    const message = (caught as Error).message;
    expect(message).toContain('环境变量配置错误');
    expect(message).toContain('PORT');
    expect(message).toContain('MODEL_BASE_URL');
    expect(message).toContain('MODEL_TIMEOUT_MS');
    expect(message).toContain('DB_FILE');
    expect(message).toContain('.env.example');
    expect(message).not.toContain('sk-should-not-print');
  });

  it('真实启动入口遇到非法 PORT 时退出码为 1 并给出清晰提示', () => {
    const result = spawnSync(
      process.execPath,
      ['--env-file-if-exists=../.env', 'src/index.ts'],
      {
        cwd: serverRoot,
        env: { ...process.env, PORT: 'not-a-port' },
        encoding: 'utf8',
        timeout: 15000,
      },
    );

    const output = (result.stdout ?? '') + (result.stderr ?? '');
    expect(result.status).toBe(1);
    expect(output).toContain('环境变量配置错误');
    expect(output).toContain('PORT');
    expect(output).toContain('1~65535');
  });
});

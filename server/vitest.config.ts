import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // 测试全部使用内存数据库；关闭自动交付以隔离旧用例的耗时，交付模块由专门测试显式验证。
    env: { DB_FILE: ':memory:', DELIVERY_AUTO_GENERATE: 'false' },
  },
});

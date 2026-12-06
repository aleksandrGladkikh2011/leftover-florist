import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Подбор букета и PNG занимают до 5 с, под замером покрытия — дольше
    testTimeout: 20_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text-summary', 'text'],
    },
  },
});

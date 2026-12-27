import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    typecheck: {
      include: ['src/__tests__/**/*.test-d.ts'],
      tsconfig: 'tsconfig.typecheck.json',
    },
  },
});

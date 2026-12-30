import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx', 'tests/v262-*.test.ts', 'tests/v262-*.test.tsx'],
    environment: 'node',
  },
});

import { defineConfig } from 'vitest/config';

// These tests start the real CLI, up to a dozen times each. Shared CI machines are slow.
export default defineConfig({ test: { testTimeout: 30_000, hookTimeout: 30_000 } });

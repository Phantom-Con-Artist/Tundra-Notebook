import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@renderer': resolve('src/renderer/src')
    }
  },
  test: {
    environment: 'node',
    // Tests that drive git or a kernel take seconds on a busy machine
    testTimeout: 30_000,
    include: ['tests/**/*.test.{ts,tsx}']
  }
})

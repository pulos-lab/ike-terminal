import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // CSS w testach wyłączony; wyjątek: `index.css` czytany jako tekst przez
    // strażnika kolorów (`lib/__tests__/pl-colors.test.ts`, import `?raw`).
    css: { include: [/index\.css/] },
  },
});

import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  base: './',
  plugins: [svelte()],
  build: {
    target: ['es2020', 'safari15'],
    sourcemap: false,
    minify: 'oxc',
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});

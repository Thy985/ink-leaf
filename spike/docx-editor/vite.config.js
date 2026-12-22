import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  base: './',
  plugins: [vue()],
  build: {
    target: 'chrome120',
    sourcemap: false,
    chunkSizeWarningLimit: 20000,
  },
});

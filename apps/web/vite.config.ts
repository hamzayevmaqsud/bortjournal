import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// в разработке API отвечает на :4000; собранный фронт раздаёт сам API
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:4000', '/health': 'http://127.0.0.1:4000' } },
  // карты исходников наружу не отдаём: по ним читается весь код фронта
  // react — отдельным куском: меняется редко и остаётся в кэше между выкладками; стили — одним файлом, порядок каскада прежний
  build: { target: 'es2022', sourcemap: false, cssCodeSplit: false, rollupOptions: { output: { manualChunks: id =>
    /node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id) ? 'react'
    // общее у стартового куска и отложенных экранов — одним файлом, а не пятью мелкими
    : /packages[\\/]core[\\/]|src[\\/]lib[\\/]|src[\\/]components[\\/](Icon|Toasts|Sheet|HelpButton|Charts)\.tsx/.test(id) ? 'shared' : undefined } } }
});

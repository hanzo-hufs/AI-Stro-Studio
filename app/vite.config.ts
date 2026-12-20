import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const appRoot = fileURLToPath(new URL('.', import.meta.url));
const rendererRoot = fileURLToPath(new URL('./src/renderer', import.meta.url));
const rendererOut = fileURLToPath(new URL('./dist/renderer', import.meta.url));

// 배포 빌드는 index.html의 엄격한 CSP를 그대로 쓴다.
// 개발 서버는 React Refresh가 인라인 스크립트를 주입하므로 CSP 메타 태그만 제거한다.
const stripCspInDev: Plugin = {
  name: 'ai-stro-strip-csp-in-dev',
  apply: 'serve',
  transformIndexHtml(html) {
    return html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/i, '');
  },
};

export default defineConfig({
  root: rendererRoot,
  base: './',
  plugins: [react(), stripCspInDev],
  build: {
    outDir: rendererOut,
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    strictPort: true,
    fs: { allow: [appRoot] },
  },
});

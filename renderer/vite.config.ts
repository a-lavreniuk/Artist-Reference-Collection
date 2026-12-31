import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import * as path from 'path';

export default defineConfig({
  root: path.resolve(__dirname),
  publicDir: path.resolve(__dirname, 'public'),
  base: './',
  plugins: [
    react(),
    {
      name: 'arc-content-security-policy',
      apply: 'build',
      transformIndexHtml() {
        const policy = [
          "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
          "font-src 'self' data:", "img-src 'self' data: blob: http://127.0.0.1:*",
          "media-src 'self' blob: data: http://127.0.0.1:*", "connect-src 'self' http://127.0.0.1:*",
          "worker-src 'self' blob:", "base-uri 'none'", "form-action 'none'", "object-src 'none'"
        ].join('; ');
        return [
          { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' },
          { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head-prepend' }
        ];
      }
    }
  ],
  resolve: {
    alias: {
      '@arc-main-shared': path.resolve(__dirname, '../src/main/shared')
    }
  },
  server: {
    port: 5173,
    strictPort: true
  },
  build: {
    outDir: path.resolve(__dirname, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      treeshake: {
        moduleSideEffects: (id) => id.includes(`${path.sep}debug${path.sep}`)
      },
      input: {
        main: path.resolve(__dirname, 'index.html'),
        screenshotPicker: path.resolve(__dirname, 'screenshot-picker.html'),
        screenshotWindowPicker: path.resolve(__dirname, 'screenshot-window-picker.html'),
        colorEyedropper: path.resolve(__dirname, 'color-eyedropper.html'),
        loadingScreen: path.resolve(__dirname, 'loading-screen.html'),
        cardViewer: path.resolve(__dirname, 'card-viewer.html')
      }
    }
  }
});

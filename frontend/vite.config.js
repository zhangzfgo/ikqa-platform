import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3780',
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyRes', (proxyRes, _req, res) => {
            const type = String(proxyRes.headers['content-type'] || '');
            if (!type.includes('text/event-stream')) return;
            res.setHeader('Cache-Control', 'no-cache, no-transform');
            res.setHeader('X-Accel-Buffering', 'no');
          });
        }
      }
    }
  }
});

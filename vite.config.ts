import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const { BRIDGE_PORT = '8787' } = loadEnv(mode, process.cwd(), 'BRIDGE_PORT');
  return {
    root: 'apps/even-app',
    base: './',
    server: {
      host: '127.0.0.1', port: 5173, strictPort: true,
      proxy: {
        '^/vault-api/(health|pages)(/|$)': {
          target: `http://127.0.0.1:${Number(BRIDGE_PORT)}`,
          rewrite: (url) => url.slice('/vault-api'.length),
        },
      },
    },
  };
});

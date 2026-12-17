import os from 'node:os';
import {defineConfig, Plugin} from 'vite';
import react from '@vitejs/plugin-react';

function detectLocalIpv4(): string {
  const nets = os.networkInterfaces();
  const candidates: { iface: string; address: string }[] = [];
  for (const [iface, infos] of Object.entries(nets)) {
    for (const info of infos || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      // 跳过 VPN / 代理虚拟网卡（198.18.x.x、169.254.x.x）
      if (info.address.startsWith('198.18.') || info.address.startsWith('169.254.')) continue;
      candidates.push({ iface, address: info.address });
    }
  }
  const preferred =
    candidates.find((c) => c.iface === 'en0') ||
    candidates.find((c) => c.iface.startsWith('en')) ||
    candidates[0];
  return preferred?.address || '127.0.0.1';
}

const localIp = process.env.VITE_BACKEND_HOST || detectLocalIpv4();
const backendTarget = `http://${localIp}:8000`;

function redirectLocalhostToLanIp(): Plugin {
  return {
    name: 'redirect-localhost-to-lan-ip',
    configureServer(server) {
      if (!localIp || localIp === '127.0.0.1') return;
      server.middlewares.use((req, res, next) => {
        const hostHeader = (req.headers.host || '').toLowerCase();
        const url = req.url || '/';
        const isApiLike =
          url.startsWith('/api') ||
          url.startsWith('/mcp') ||
          url.startsWith('/hermes') ||
          url.startsWith('/oauth') ||
          url.startsWith('/.well-known') ||
          url.startsWith('/@');
        if (
          !isApiLike &&
          req.method === 'GET' &&
          (hostHeader.startsWith('localhost:') || hostHeader === 'localhost' || hostHeader.startsWith('127.0.0.1:'))
        ) {
          const port = server.config.server.port || 5173;
          res.statusCode = 302;
          res.setHeader('Location', `http://${localIp}:${port}${url}`);
          res.end();
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), redirectLocalhostToLanIp()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: backendTarget, changeOrigin: true },
      '/mcp': { target: backendTarget, changeOrigin: true },
      '/hermes': { target: backendTarget, changeOrigin: true },
      '/.well-known': { target: backendTarget, changeOrigin: true },
      '/oauth': { target: backendTarget, changeOrigin: true },
    },
  },
});

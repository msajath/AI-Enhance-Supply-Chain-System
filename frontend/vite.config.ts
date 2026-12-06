import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';
import os from 'os';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // Load env variables from the repository root .env
  const env = loadEnv(mode, path.resolve(__dirname, '..'), '');
  const demoEnabled = mode === 'development' && env.VITE_DEMO_LOGINS !== 'false';
  // Created explicitly by scripts/create-demo-roles.ts; never included in production.
  const privateDemoFile = path.join(os.homedir(), 'Qorvenz_Private_Demo', 'accounts.json');
  const additional: Record<string, string> = demoEnabled && fs.existsSync(privateDemoFile)
    ? JSON.parse(fs.readFileSync(privateDemoFile, 'utf8')) : {};

  // Quick demo logins on the sign-in page (development only). The passwords come from the
  // same SEED_PASSWORD_* values the seed script uses, so the buttons always match the database.
  // In a production build this is null and the demo panel is not shown.
  const demoPasswords = demoEnabled ? {
    admin: env.SEED_PASSWORD_ADMIN ?? '',
    fleet: env.SEED_PASSWORD_FLEET ?? '',
    warehouse: env.SEED_PASSWORD_WAREHOUSE_CEN ?? '',
    storekeeper: env.SEED_PASSWORD_STOREKEEPER_MAT ?? '',
    additional,
  } : null;

  return {
    define: { __DEMO_PASSWORDS__: JSON.stringify(demoPasswords) },
    plugins: [react()],
    envDir: path.resolve(__dirname, '..'),
    server: {
      port: 5173,
      host: env.DEV_WEB_HOST || true,
      strictPort: true,
      proxy: {
        '/api': {
          target: env.VITE_API_BASE_URL || 'http://127.0.0.1:4000',
          changeOrigin: true,
        },
        '/health': {
          target: env.VITE_API_BASE_URL || 'http://127.0.0.1:4000',
          changeOrigin: true,
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
  };
});

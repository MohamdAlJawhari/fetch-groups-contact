// Contact Export: PM2 config (T37). From the repo root: pm2 start deploy\ecosystem.config.cjs
// This server: backend on 3010 (PORT=3010 in backend\.env), frontend on 3011 (ports 3000/443 are taken).
// Build both apps first (see deploy/README.md). Secrets stay in backend\.env, never here.
const path = require('path');

const root = path.resolve(__dirname, '..');

module.exports = {
  apps: [
    {
      name: 'backend',
      cwd: path.join(root, 'backend'), // dotenv reads backend\.env from here
      script: 'dist/server.js',
      env: { NODE_ENV: 'production' },
      exp_backoff_restart_delay: 1000, // e.g. PostgreSQL not up yet after a reboot
      kill_timeout: 10000,
      time: true,
    },
    {
      name: 'frontend',
      cwd: path.join(root, 'frontend'),
      // Run Next.js directly with node: on Windows PM2 cannot run npm.cmd.
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p 3011 -H 127.0.0.1', // only Caddy (same machine) can reach it
      env: { NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' },
      exp_backoff_restart_delay: 1000,
      time: true,
    },
  ],
};

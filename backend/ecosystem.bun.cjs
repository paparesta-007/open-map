/**
 * PM2 production process config for running the LiveTracking backend under Bun (`bun:sqlite` native).
 * Install Bun once on Ubuntu: `curl -fsSL https://bun.sh/install | bash`
 * Start with: `pm2 start ecosystem.bun.cjs --update-env && pm2 save`
 */
module.exports = {
  apps: [
    {
      name: 'livetracking-backend',
      cwd: __dirname,
      script: 'dist/index.js',
      interpreter: '/usr/local/bin/bun',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '420M',
      restart_delay: 3000,
      env: {
        NODE_ENV: 'production',
        BROADCAST_INTERVAL_MS: '3000',
        GTFS_MAX_STATIC_FEEDS: '1',
        GTFS_SQLITE_ENABLED: 'true',
        GTFS_BATCH_HOUR: '2',
        GTFS_EXTERNAL_CRON: 'true',
        LAZY_FUEL_SERVICE: 'true',
        ENABLE_SCHEDULE_WORKER: 'true',
        SCHEDULE_FEEDS_ALLOWLIST: 'milano-atm,torino-metro,roma-metro',
        ENABLE_TFL_WORKER: 'false',
        DISABLE_APP_COMPRESSION: 'true',
        WS_PER_MESSAGE_DEFLATE: 'false',
      },
    },
  ],
};

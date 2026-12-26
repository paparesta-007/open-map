/**
 * PM2 production process config tuned for a 1 GiB RAM VM (Azure B2ats v2 / GCP e2-micro + 2 GB swap).
 * On a 2+ GiB RAM VM (e.g. GCP e2-small), you can raise --max-old-space-size to 1400 and max_memory_restart to '1500M'.
 */
module.exports = {
  apps: [
    {
      name: 'livetracking-backend',
      cwd: __dirname,
      script: 'dist/index.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '460M',
      restart_delay: 3000,
      node_args: '--max-old-space-size=300',
      env: {
        NODE_ENV: 'production',
        BROADCAST_INTERVAL_MS: '3000',
        GTFS_MAX_STATIC_FEEDS: '2',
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

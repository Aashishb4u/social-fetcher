// PM2 settings for production. Deploy or restart with `npm run pm2`.
module.exports = {
  apps: [{
    name: "teleprompter",
    cwd: __dirname,
    // The Node.js that runs this deploy also runs the app, so nvm versions cannot get mixed up.
    script: process.execPath,
    args: "server.ts",
    interpreter: "none",
    env: { NODE_ENV: "production", PORT: 5005 },
    // Sessions live in this process's memory, so there must be exactly one.
    instances: 1,
    exec_mode: "fork",
    autorestart: true,
    exp_backoff_restart_delay: 100, // wait longer each time if it keeps crashing
    max_memory_restart: "500M",
  }],
};

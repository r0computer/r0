// pm2 process for the r0 gateway (user r0). Listens on 127.0.0.1:8787 only.
module.exports = {
  apps: [{
    name: 'r0-gateway',
    script: 'dist/gateway/server.mjs',
    cwd: __dirname,
    env: { NODE_ENV: 'production', PORT: '8787', R0_TLS_HOST: 'app.r0.computer', R0_LIST_AMD: '1', R0_API_TRUST_PROXY: '1', R0_PROOF_DIR: '/var/www/r0-proof', R0_WEB_SEARCH: '1', R0_SHIELDED: '1', R0_SHIELDED_TRIAL: '1', R0_SHIELDED_PROGRAMS: '1', R0_SHIELDED_DAILY_FILE: require('node:path').join(require('node:os').homedir(), 'work', 'OWNER_TODO.md') },
    max_memory_restart: '400M',
    time: false,
    merge_logs: true,
  }],
};

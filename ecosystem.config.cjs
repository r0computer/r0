// pm2 process for the r0 gateway (user r0). Listens on 127.0.0.1:8787 only.
module.exports = {
  apps: [{
    name: 'r0-gateway',
    script: 'dist/gateway/server.mjs',
    cwd: __dirname,
    env: { NODE_ENV: 'production', PORT: '8787', R0_TLS_HOST: 'app.r0.computer', R0_LIST_AMD: '1', R0_API_TRUST_PROXY: '1', R0_PROOF_DIR: '/var/www/r0-proof', R0_WEB_SEARCH: '1', R0_SHIELDED: '1', R0_SHIELDED_TRIAL: '1', R0_FREE_BOOST_UNTIL: '2026-12-28T00:00:00Z', R0_FREE_BOOST_GRANTS: '5', R0_FREE_BOOST_TOTAL: '50000', R0_SHIELDED_PROGRAMS: '1', R0_SHIELDED_DAILY_FILE: require('node:path').join(require('node:os').homedir(), 'work', 'OWNER_TODO.md'),
      // X402-mainnet: the owner's payee for real USDC on Base (a cold wallet, 2026-12-25). Sales need R0_MAIN2=1 AND the
      // owner's own line 'MAIN2 GO' in TASK.md (main2Gate). The owner wrote MAIN2 GO on 2026-12-26; stop at any time
      // with tools/main2-off.sh "reason" (no deploy needed), or remove R0_MAIN2 here and deploy.
      R0_MAIN2: '1', R0_MAIN2_PAYTO: '0xCD5fe0B274E99241eE4b42BCD99d8B20B10054B5',
      // R0_SIDECAR (sidecar.ts): paths handed on to other processes on this machine, read from .data/sidecar (not in
      // the repository); empty when the file is missing.
      // MAIL-batch: r0 mail's leaves and book heads in the hourly batch, only with this token (read from .secrets/mail.env, never here)
      R0_MAIL_BATCH_TOKEN: (() => { try { return (/^R0_MAIL_BATCH_TOKEN=(\S+)/m.exec(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '.secrets', 'mail.env'), 'utf8')) || [])[1] ?? ''; } catch { return ''; } })(),
      R0_SIDECAR: (() => { try { return require('node:fs').readFileSync(require('node:path').join(__dirname, '.data', 'sidecar'), 'utf8').trim(); } catch { return ''; } })() },
    max_memory_restart: '1500M',
    time: false,
    merge_logs: true,
  }],
};

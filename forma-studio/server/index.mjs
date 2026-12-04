import { createApp } from './app.mjs';

const token = process.env.FORMA_TOKEN || '';
if (!token) {
  console.error('FORMA_TOKEN is required: refusing to start without it');
  process.exit(1);
}

const port = Number(process.env.PORT || 3000);
const timeout = Number(process.env.FORMA_EVAL_TIMEOUT_MS || 120_000);

const app = await createApp({
  token,
  dataDir: process.env.DATA_DIR || '/data',
  evalTimeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 120_000,
  githubToken: process.env.GITHUB_TOKEN || '',
  animBin: process.env.TRITOU_ANIM_BIN || '',
});

app.server.listen(port, () => console.log(new Date().toISOString(), `forma-studio listening on :${port}`));

let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    await app.close().catch(() => {});
    process.exit(0);
  });
}

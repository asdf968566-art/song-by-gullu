// Starts a fresh local copy of Galla for the tests: empty database, nothing shared between runs.
import { execFileSync, spawn } from 'node:child_process';
import { rmSync } from 'node:fs';

const port = process.env.PORT || '8798';
const state = `.wrangler/test-state-${port}`;
rmSync(state, { recursive: true, force: true });
execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state], { stdio: 'inherit' });
const p = spawn('npx', ['wrangler', 'dev', '--local', '--port', port, '--persist-to', state,
  '--var', 'ASSET_LINKS:[{"relation":["delegate_permission/common.handle_all_urls"]}]'], { stdio: 'inherit' });
const stop = () => p.kill('SIGTERM');
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
p.on('exit', (code) => process.exit(code ?? 0));

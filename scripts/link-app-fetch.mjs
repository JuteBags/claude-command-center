// Take the app's setup program from a finished GitHub run into CCC_HOME/link-app and name them in link/app.json (commit that).
// Run: node scripts/link-app-fetch.mjs <run id>
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { createHash } from 'node:crypto'; import { execFileSync } from 'node:child_process';
const run = process.argv[2], root = path.join(import.meta.dirname, '..'); if (!/^\d+$/.test(run ?? '')) throw new Error('which run?');
const info = JSON.parse(execFileSync('gh', ['run', 'view', run, '--json', 'conclusion,workflowName,headSha'], { cwd: root, encoding: 'utf8' }));
if (info.conclusion !== 'success' || info.workflowName !== 'link-app') throw new Error(`that run is ${info.workflowName}: ${info.conclusion}`);
const t = fs.mkdtempSync(path.join(os.tmpdir(), 'link-app-')), to = path.join(process.env.CCC_HOME ?? path.join(os.homedir(), '.config/ccc'), 'link-app');
execFileSync('gh', ['run', 'download', run, '-n', 'link-app', '-D', t], { cwd: root }); fs.mkdirSync(to, { recursive: true });
const out = { version: /^version = "(.+)"$/m.exec(fs.readFileSync(path.join(root, 'link-app/daemon/Cargo.toml'), 'utf8'))[1], commit: info.headSha };
const b = fs.readFileSync(path.join(t, 'link-app/target/release/ccc-link-app.exe')); out.sha256 = createHash('sha256').update(b).digest('hex'); fs.writeFileSync(path.join(to, 'CCC-Link-Setup.exe'), b);
fs.writeFileSync(path.join(root, 'link/app.json'), `${JSON.stringify(out, null, 2)}\n`); fs.rmSync(t, { recursive: true }); console.log(out);

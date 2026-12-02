#!/usr/bin/env node
// Entry point. The server is TypeScript run directly by Node (type stripping, Node >= 22.18).
process.removeAllListeners('warning');
process.on('warning', (w) => { if (w.name !== 'ExperimentalWarning') console.warn(w); });
const { cli } = await import('../server/cli.ts');
try {
  await cli(process.argv.slice(2));
} catch (e) {
  console.error(`ccc: ${e?.message ?? e}`);
  process.exit(1);
}

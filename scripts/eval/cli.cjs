#!/usr/bin/env node
// AI Roundtable external controlled evaluation CLI launcher.
// Compiles scripts/eval/runner.ts in memory with vite's esbuild (zero temporary JS files on disk)
// and executes under Electron's embedded Node (ABI139) via scripts/electron-node.cjs.
const Module = require('node:module');
const { join, resolve } = require('node:path');

const root = resolve(__dirname, '../..');
const esbuild = Module.createRequire(require.resolve('vite'))('esbuild');
const [output] = esbuild.buildSync({
  entryPoints: [join(root, 'scripts/eval/runner.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  write: false,
  logLevel: 'silent',
}).outputFiles;

const filename = join(root, 'scripts/eval/.eval-runner.cjs');
const compiled = new Module(filename);
compiled.filename = filename;
compiled.paths = Module._nodeModulePaths(root);
compiled._compile(output.text, filename);

Promise.resolve(compiled.exports.runCli(process.argv.slice(2), { repoRoot: root }))
  .then(code => {
    process.exit(typeof code === 'number' ? code : 0);
  })
  .catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });

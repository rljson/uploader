#!/usr/bin/env node

/**
 * @license
 * Copyright (c) rljson
 *
 * Use of this source code is governed by terms that can be
 * found in the LICENSE file in the root of this package.
 */

// Builds the program rljson-upload as a single executable of Node (SEA) for
// the platform it runs on: bundles src/bin.ts with all its dependencies into
// one CommonJS file, then lets Node build the executable from it.
// Usage: node scripts/build-exe.js
// Output: exe/rljson-upload (rljson-upload.exe on Windows)

import { execFileSync } from 'child_process';
import fs from 'fs';
import { builtinModules } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import { build } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'exe');
const bundle = path.join(outDir, 'rljson-upload.cjs');
const exe = path.join(
  outDir,
  process.platform === 'win32' ? 'rljson-upload.exe' : 'rljson-upload',
);

// .............................................................................
// One file with every dependency; only the modules of Node stay outside
await build({
  root,
  configFile: false,
  logLevel: 'warn',
  build: {
    outDir,
    emptyOutDir: true,
    minify: false,
    lib: {
      entry: path.join(root, 'src', 'bin.ts'),
      formats: ['cjs'],
      fileName: () => 'rljson-upload.cjs',
    },
    rollupOptions: {
      external: [...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
    },
  },
});

// .............................................................................
// The executable
const seaConfig = path.join(outDir, 'sea-config.json');
fs.writeFileSync(
  seaConfig,
  JSON.stringify(
    {
      main: bundle,
      output: exe,
      disableExperimentalSEAWarning: true,
      useCodeCache: false,
      useSnapshot: false,
    },
    null,
    2,
  ),
);
execFileSync(process.execPath, ['--build-sea', seaConfig], {
  stdio: 'inherit',
});

// macOS runs only signed executables; sign it for this machine
if (process.platform === 'darwin') {
  execFileSync('codesign', ['--sign', '-', '--force', exe], {
    stdio: 'inherit',
  });
}

console.log(`Built ${path.relative(root, exe)}`);

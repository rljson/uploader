// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

// Runs the demo, see demo/README.md.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { runDemo } from './demo.ts';

const { values } = parseArgs({
  options: {
    cars: { type: 'string', default: '1000' },
    years: { type: 'string', default: '3' },
    out: { type: 'string' },
    master: { type: 'string' },
    route: { type: 'string', default: 'cars' },
    path: { type: 'string', default: '/api/socket.io' },
  },
});

process.exitCode = await runDemo({
  cars: Number(values.cars),
  years: Number(values.years),
  out: values.out
    ? resolve(values.out)
    : mkdtempSync(join(tmpdir(), 'rljson-upload-demo-')),
  master: values.master,
  route: values.route,
  path: values.path,
  log: (line) => console.log(line),
});

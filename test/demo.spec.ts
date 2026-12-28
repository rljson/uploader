// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runDemo } from '../demo/demo.ts';
import { Master, startMaster } from './master.ts';

describe('demo', () => {
  let out: string;
  let lines: string[];
  let master: Master | undefined;

  const run = (url?: string) =>
    runDemo({
      cars: 20,
      years: 2,
      out,
      master: url,
      route: 'cars',
      path: '/api/socket.io',
      log: (line) => lines.push(line),
    });

  beforeEach(async () => {
    out = await mkdtemp(join(tmpdir(), 'uploader-demo-'));
    lines = [];
    master = undefined;
  });

  afterEach(async () => {
    await master?.stop();
    await rm(out, { recursive: true, force: true });
  });

  it('uploads every model year to a master of its own', async () => {
    expect(await run()).toBe(0);
    expect((await readdir(out)).sort()).toEqual([
      'uploader-cache',
      'velora-cars-2030.json',
      'velora-cars-2031.json',
    ]);
    expect(lines.filter((line) => line.startsWith('Sent '))).toHaveLength(2);

    const [first, second] = lines.slice(-2);
    const ref = /: (\S+), the first version$/.exec(first!)![1];
    expect(first).toContain('version 1 of "velora-cars"');
    expect(second).toContain('version 2 of "velora-cars"');
    expect(second).toContain(`built on ${ref}`);
  });

  it('uploads to a running master and sends nothing the second time', async () => {
    master = await startMaster('cars', '/api/socket.io');
    expect(await run(master.url)).toBe(0);
    lines = [];
    expect(await run(master.url)).toBe(0);
    expect(lines.filter((l) => l.startsWith('Sent 0 rows'))).toHaveLength(2);
    expect(lines.join('\n')).toContain('with the same data. Nothing was sent.');
  });
});

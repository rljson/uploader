// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { MissingRows } from '@rljson/db';
import { Io } from '@rljson/io';
import { Json } from '@rljson/json';
import { Server } from '@rljson/server';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CliEnv, defaultCliEnv, exitCodes, runCli, usage } from '../src/cli.ts';
import { Uploader } from '../src/uploader.ts';
import { catalog2025, catalog2026 } from './catalog.ts';
import { deadUrl, startMaster } from './master.ts';

// .............................................................................
describe('runCli', () => {
  let uploader: Uploader;
  let master: Server;
  let masterIo: Io;
  let lines: string[];
  let files: Record<string, string>;
  let env: CliEnv;

  beforeEach(async () => {
    ({ uploader, master, masterIo } = await Uploader.example());
    lines = [];
    files = {
      'v1.json': JSON.stringify(catalog2025().rljson),
      'v2.json': JSON.stringify(catalog2026().rljson),
    };
    env = {
      log: (line) => lines.push(line),
      readFile: async (path) => {
        if (!(path in files)) throw new Error(`ENOENT: ${path}`);
        return files[path]!;
      },
      connect: async () => uploader,
    };
    // The command line closes the uploader after each run; the tests run it
    // several times on the same uploader and tear it down at the end
    vi.spyOn(uploader, 'close').mockResolvedValue();
  });

  afterEach(async () => {
    await uploader.client.tearDown();
    await master.tearDown();
  });

  const run = (...args: string[]) =>
    runCli([...args, '--master', 'http://m', '--route', 'catalogs'], env);

  it('prints the help', async () => {
    expect(await runCli(['--help'], env)).toBe(exitCodes.ok);
    expect(lines).toEqual([usage]);
  });

  it('uploads the only row of the table', async () => {
    const code = await run('v1.json', '--id', 'velora', '--version', '1');

    expect(code).toBe(exitCodes.ok);
    const ref = catalog2025().ref;
    expect(lines).toEqual([
      expect.stringMatching(
        new RegExp(`^Sent 7 rows, \\d+ bytes. The master holds "${ref}".$`),
      ),
    ]);
    expect(await new MissingRows(masterIo).holds(ref)).toBe(true);
  });

  it('checks without sending', async () => {
    const code = await run('v1.json', '--check');

    expect(code).toBe(exitCodes.ok);
    expect(lines).toEqual([
      'The check found 6 rows to send. Nothing was sent.',
      expect.stringMatching(/^Would send 6 rows, \d+ bytes.$/),
    ]);
    expect(await new MissingRows(masterIo).holds(catalog2025().ref)).toBe(
      false,
    );
  });

  it('derives against the predecessor named with --previous', async () => {
    expect(await run('v1.json')).toBe(exitCodes.ok);
    lines = [];

    const code = await run('v2.json', '--previous', catalog2025().ref);

    expect(code).toBe(exitCodes.ok);
    const [line] = lines;
    const ref = /The master holds "(.*)"\.$/.exec(line!)![1]!;
    expect(ref).not.toBe(catalog2026().ref);
    expect(await new MissingRows(masterIo).holds(ref)).toBe(true);
  });

  it('uploads the row named with --ref', async () => {
    // Both model years in one file: two rows in the table catalogs
    const a = catalog2025().rljson as Record<string, { _data: Json[] }>;
    const b = catalog2026().rljson as Record<string, { _data: Json[] }>;
    const two: Record<string, unknown> = {};
    for (const key of Object.keys(a)) {
      const rows = new Map(
        [...a[key]!._data, ...b[key]!._data].map((r) => [r['_hash'], r]),
      );
      two[key] = { ...a[key], _data: [...rows.values()] };
    }
    files['two.json'] = JSON.stringify(two);

    expect(await run('two.json')).toBe(exitCodes.data);
    expect(lines).toEqual([
      'The table "catalogs" of the data has 2 rows. ' +
        'Name the row to upload with --ref.',
    ]);

    lines = [];
    expect(await run('two.json', '--ref', catalog2025().ref)).toBe(
      exitCodes.ok,
    );
  });

  it('exits 1 for data that is not valid', async () => {
    expect(await run('v1.json', '--version', '1')).toBe(exitCodes.data);
    expect(lines[0]).toMatch(/^A version needs the id/);
  });

  it('exits 2 when the master refuses', async () => {
    await run('v1.json', '--id', 'velora', '--version', '1');
    lines = [];

    expect(await run('v2.json', '--id', 'velora', '--version', '1')).toBe(
      exitCodes.master,
    );
    expect(lines[0]).toMatch(/is on the master already/);
  });

  it('exits 2 when the master cannot be reached', async () => {
    env.connect = () => Promise.reject(new Error('The master is away'));

    expect(await run('v1.json')).toBe(exitCodes.master);
    expect(lines).toEqual(['The master is away']);
  });

  it('exits 1 without file, master or route', async () => {
    expect(await runCli(['v1.json'], env)).toBe(exitCodes.data);
    expect(lines[0]).toBe(`Name one file, --master and --route.\n\n${usage}`);
    expect(
      await runCli(['a.json', 'b.json', '--master', 'm', '--route', 'r'], env),
    ).toBe(exitCodes.data);
  });

  it('exits 1 for an unknown option', async () => {
    expect(await run('v1.json', '--colour')).toBe(exitCodes.data);
    expect(lines[0]).toMatch(/--colour/);
    expect(lines[0]).toMatch(/Usage: rljson-upload/);
  });

  it('exits 1 for a file it cannot read', async () => {
    expect(await run('missing.json')).toBe(exitCodes.data);
    expect(lines).toEqual([
      'The file missing.json cannot be read: ENOENT: missing.json',
    ]);
  });

  it('exits 1 for a file that is not JSON', async () => {
    files['bad.json'] = '{ no';

    expect(await run('bad.json')).toBe(exitCodes.data);
    expect(lines[0]).toMatch(/^The file bad.json is not JSON: /);
  });

  it('exits 1 for JSON that holds no Rljson', async () => {
    for (const text of ['null', '1', '"text"']) {
      files['other.json'] = text;
      expect(await run('other.json')).toBe(exitCodes.data);
      expect(lines.at(-1)).toBe(
        'The file other.json holds no Rljson. Name a file with tables.',
      );
    }
    files['other.json'] = '{"catalogs":{"_data":[null]}}';
    expect(await run('other.json')).toBe(exitCodes.data);
    expect(lines.at(-1)).toMatch(/^The data is not valid Rljson: /);
  });

  it('exits 1 for an error nobody expected', async () => {
    vi.spyOn(uploader, 'upload').mockRejectedValue(new Error('surprise'));
    expect(await run('v1.json')).toBe(exitCodes.data);
    expect(lines).toEqual(['surprise']);
  });

  it('exits 1 for an empty version', async () => {
    expect(await run('v1.json', '--id', 'velora', '--version', '')).toBe(
      exitCodes.data,
    );
    expect(lines[0]).toContain('is not a whole number');
  });

  it('exits 1 for data without the table', async () => {
    files['empty.json'] = '{}';

    expect(await run('empty.json')).toBe(exitCodes.data);
    expect(lines[0]).toMatch(/has 0 rows/);
  });
});

// .............................................................................
describe('the program', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'uploader-cli-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('uploads a file to a master by URL', async () => {
    const master = await startMaster('cars', '/api/socket.io');
    const file = join(dir, 'catalog.json');
    writeFileSync(file, JSON.stringify(catalog2025().rljson));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    const code = await runCli([
      file,
      '--master',
      master.url,
      '--route',
      'cars',
      '--path',
      '/api/socket.io',
      '--id',
      'velora',
      '--version',
      '1',
      '--data-dir',
      join(dir, 'cache'),
    ]);
    await master.stop();

    expect(log.mock.calls.flat().join('\n')).toMatch(/^Sent 7 rows/);
    expect(code).toBe(exitCodes.ok);
    expect(defaultCliEnv.connect).toBeTypeOf('function');
  });

  it('exits 2 for a master that is not there', async () => {
    const file = join(dir, 'catalog.json');
    writeFileSync(file, JSON.stringify(catalog2025().rljson));
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const code = await runCli([
      file,
      '--master',
      await deadUrl(),
      '--route',
      'cars',
      '--data-dir',
      join(dir, 'cache'),
    ]);

    expect(code).toBe(exitCodes.master);
  });

  it('runs from bin with the arguments of the process', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const argv = process.argv;
    process.argv = ['node', 'rljson-upload', '--help'];
    try {
      await import('../src/bin.ts');
      await vi.waitFor(() => expect(log).toHaveBeenCalledWith(usage));
    } finally {
      process.argv = argv;
    }
    await vi.waitFor(() => expect(process.exitCode).toBe(exitCodes.ok));
  });
});

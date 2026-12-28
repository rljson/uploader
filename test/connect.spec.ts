// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { MissingRows } from '@rljson/db';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { localStoreFile, Uploader } from '../src/uploader.ts';
import { catalog2025, catalog2026 } from './catalog.ts';
import { deadUrl, Master, startMaster } from './master.ts';

describe('Uploader.connect', () => {
  let master: Master;
  let dataDir: string;

  beforeEach(async () => {
    master = await startMaster();
    dataDir = join(mkdtempSync(join(tmpdir(), 'uploader-')), 'cache');
  });

  afterEach(async () => {
    await master.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const upload = async (uploader: Uploader, version: number) => {
    const data = version === 1 ? catalog2025() : catalog2026();
    return uploader.upload(data.rljson, {
      table: 'catalogs',
      ref: data.ref,
      id: 'velora',
      version,
    });
  };

  it('uploads to a master by URL with a SQLite store in the data folder', async () => {
    const uploader = await Uploader.connect({
      master: master.url,
      route: 'catalogs',
      dataDir,
    });
    const result = await upload(uploader, 1);
    await uploader.close();

    expect(result.ok).toBe(true);
    expect(await new MissingRows(master.io).holds(result.ref!)).toBe(true);
    const file = localStoreFile({ master: master.url, route: 'catalogs' });
    expect(existsSync(join(dataDir, file))).toBe(true);
  });

  it('keeps the local store for the next upload', async () => {
    const first = await Uploader.connect({
      master: master.url,
      route: 'catalogs',
      dataDir,
    });
    await upload(first, 1);
    await first.close();

    const second = await Uploader.connect({
      master: master.url,
      route: 'catalogs',
      dataDir,
      limits: { maxBatchRows: 50 },
    });
    const result = await upload(second, 2);
    await second.close();

    expect(second.limits.maxBatchRows).toBe(50);
    expect(result.messages).toEqual([]);
    expect(result.predecessor).toBe(catalog2025().ref);
  });

  it('uploads a version after checking it with the same data folder', async () => {
    const connect = () =>
      Uploader.connect({ master: master.url, route: 'catalogs', dataDir });
    const data = catalog2025();
    const options = { table: 'catalogs', ref: data.ref, id: 'velora' };

    const checker = await connect();
    const check = await checker.upload(data.rljson, {
      ...options,
      version: 1,
      check: true,
    });
    await checker.close();
    expect(check.ok).toBe(true);

    const sender = await connect();
    const sent = await sender.upload(data.rljson, { ...options, version: 1 });
    await sender.close();

    expect(sent.messages).toEqual([]);
    expect(sent.ok).toBe(true);
  });

  it('keeps the data of another master out of the local store', async () => {
    const first = await Uploader.connect({
      master: master.url,
      route: 'catalogs',
      dataDir,
    });
    const { ref } = await upload(first, 1);
    await first.close();

    const other = await startMaster();
    const second = await Uploader.connect({
      master: other.url,
      route: 'catalogs',
      dataDir,
    });
    const data = catalog2026();
    const result = await second.upload(data.rljson, {
      table: 'catalogs',
      ref: data.ref,
      previous: ref!,
    });
    await second.close();
    await other.stop();

    expect(result.messages).toEqual([
      `The master lacks the predecessor "${ref}". Upload the predecessor first.`,
    ]);
  });

  it('keeps the local store in memory without a data folder', async () => {
    const uploader = await Uploader.connect({
      master: master.url,
      route: 'catalogs',
    });
    const result = await upload(uploader, 1);
    await uploader.close();

    expect(result.ok).toBe(true);
    expect(existsSync(dataDir)).toBe(false);
  });

  it('takes the socket.io path of the master', async () => {
    const other = await startMaster('catalogs', '/api/socket.io');
    const uploader = await Uploader.connect({
      master: other.url,
      route: 'catalogs',
      path: '/api/socket.io',
    });
    const result = await upload(uploader, 1);
    await uploader.close();
    await other.stop();

    expect(result.ok).toBe(true);
  });

  it('says so when the master cannot be reached', async () => {
    const url = await deadUrl();

    await expect(
      Uploader.connect({ master: url, route: 'catalogs', dataDir }),
    ).rejects.toThrow(`The master at ${url} cannot be reached:`);
  });
});

// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { Route } from '@rljson/rljson';

import { describe, expect, it } from 'vitest';

import { Uploader } from '../src/uploader.ts';
import { catalog2025 } from './catalog.ts';

describe('Uploader', () => {
  it('example uploads to a master in memory', async () => {
    const { uploader, master } = await Uploader.example();
    const data = catalog2025();

    const result = await uploader.upload(data.rljson, {
      table: 'catalogs',
      ref: data.ref,
    });

    expect(result.ok).toBe(true);
    await uploader.client.tearDown();
    await master.tearDown();
  });

  it('example takes the limits and the route', async () => {
    const { uploader, master } = await Uploader.example({
      limits: { maxBatchRows: 3 },
      route: Route.fromFlat('other'),
    });

    expect(uploader.limits.maxBatchRows).toBe(3);
    expect(master.route.flat).toBe('/other');
    await uploader.client.tearDown();
    await master.tearDown();
  });
});

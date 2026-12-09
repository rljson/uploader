// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { Rljson } from '@rljson/rljson';
import { uploadLimits } from '@rljson/server';

import { describe, expect, it } from 'vitest';

import {
  cutBatches,
  jsonBytes,
  oversizedRows,
  TableRow,
  tableRows,
} from '../src/batches.ts';

const rows = (count: number, table = 'notes'): TableRow[] =>
  Array.from({ length: count }, (_, i) => ({
    table,
    type: 'components',
    row: { _hash: `h${i}`, text: 'x'.repeat(100) },
  }));

describe('jsonBytes', () => {
  it('counts the bytes of the JSON, not its characters', () => {
    expect(jsonBytes('ä')).toBe(4);
  });
});

describe('tableRows', () => {
  it('lists the rows of every table and skips the keys with _', () => {
    const rljson = {
      _hash: 'h',
      a: { _type: 'components', _data: [{ x: 1 }, { x: 2 }] },
      b: { _type: 'layers', _data: [{ y: 1 }] },
    } as unknown as Rljson;
    expect(tableRows(rljson)).toEqual([
      { table: 'a', type: 'components', row: { x: 1 } },
      { table: 'a', type: 'components', row: { x: 2 } },
      { table: 'b', type: 'layers', row: { y: 1 } },
    ]);
  });
});

describe('oversizedRows', () => {
  it('names every row above the limit', () => {
    const messages = oversizedRows(
      rows(2),
      uploadLimits({ maxRowBytes: 50 }),
    );
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatch(
      /^Row "h0" of table "notes" has \d+ bytes; the master accepts at most 50\./,
    );
  });

  it('is empty when every row fits', () => {
    expect(oversizedRows(rows(2), uploadLimits())).toEqual([]);
  });
});

describe('cutBatches', () => {
  it('keeps every batch below the row limit', () => {
    const batches = cutBatches(rows(5), uploadLimits({ maxBatchRows: 2 }));
    expect(batches.map((batch) => tableRows(batch).length)).toEqual([2, 2, 1]);
  });

  it('keeps every batch below the byte limit', () => {
    const limits = uploadLimits({ maxBatchBytes: 1024 + 300 });
    const batches = cutBatches(rows(6), limits);
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      expect(jsonBytes(batch)).toBeLessThanOrEqual(limits.maxBatchBytes);
    }
    expect(batches.flatMap(tableRows)).toEqual(rows(6));
  });

  it('groups the rows of several tables into one batch', () => {
    const batches = cutBatches(
      [...rows(1, 'a'), ...rows(1, 'b')],
      uploadLimits(),
    );
    expect(Object.keys(batches[0]!)).toEqual(['a', 'b']);
  });

  it('returns no batch for no rows', () => {
    expect(cutBatches([], uploadLimits())).toEqual([]);
  });
});

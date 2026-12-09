// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { Json } from '@rljson/json';
import { ContentType, Rljson } from '@rljson/rljson';
import { UploadLimits } from '@rljson/server';

// .............................................................................
/** A row and the table it belongs to. */
export interface TableRow {
  /** The table. */
  table: string;

  /** The type of the table, e.g. "components". */
  type: ContentType;

  /** The row. */
  row: Json;
}

/** Bytes kept free in every batch for what wraps the rows. */
const batchMargin = 1024;

/** Bytes a table adds to a batch besides its rows. */
const tableOverhead = 64;

// .............................................................................
/**
 * The bytes of a value as JSON.
 * @param value - The value.
 * @returns The bytes.
 */
export const jsonBytes = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value));

// .............................................................................
/**
 * Lists the rows of an Rljson object with their tables.
 * @param rljson - The rows by table.
 * @returns The rows.
 */
export const tableRows = (rljson: Rljson): TableRow[] => {
  const rows: TableRow[] = [];
  for (const [table, content] of Object.entries(rljson)) {
    if (table.startsWith('_')) continue;
    const { _data, _type } = content as { _data: Json[]; _type: ContentType };
    for (const row of _data) rows.push({ table, type: _type, row });
  }
  return rows;
};

// .............................................................................
/**
 * Names every row above the size limit of a single row.
 * @param rows - The rows.
 * @param limits - The limits.
 * @returns One sentence per row that is too large.
 */
export const oversizedRows = (
  rows: TableRow[],
  limits: UploadLimits,
): string[] =>
  rows
    .map(({ table, row }) => ({ table, row, bytes: jsonBytes(row) }))
    .filter(({ bytes }) => bytes > limits.maxRowBytes)
    .map(
      ({ table, row, bytes }) =>
        `Row "${row['_hash']}" of table "${table}" has ${bytes} bytes; ` +
        `the master accepts at most ${limits.maxRowBytes}. ` +
        'Split the data into smaller rows.',
    );

// .............................................................................
/**
 * Cuts rows into batches below the limits of the master. Every row must be
 * below `maxRowBytes`, see {@link oversizedRows}.
 * @param rows - The rows.
 * @param limits - The limits.
 * @returns The batches, each an Rljson object.
 */
export const cutBatches = (
  rows: TableRow[],
  limits: UploadLimits,
): Rljson[] => {
  const maxBytes = limits.maxBatchBytes - batchMargin;
  const batches: Rljson[] = [];
  let batch: Rljson = {};
  let count = 0;
  let bytes = 0;

  for (const { table, type, row } of rows) {
    const rowBytes = jsonBytes(row) + 1;
    const added = rowBytes + (batch[table] ? 0 : tableOverhead);
    if (
      count > 0 &&
      (count >= limits.maxBatchRows || bytes + added > maxBytes)
    ) {
      batches.push(batch);
      batch = {};
      count = 0;
      bytes = 0;
    }
    const content = (batch[table] ??= { _data: [], _type: type }) as {
      _data: Json[];
    };
    content._data.push(row);
    count++;
    bytes += rowBytes + (content._data.length === 1 ? tableOverhead : 0);
  }

  if (count > 0) batches.push(batch);
  return batches;
};

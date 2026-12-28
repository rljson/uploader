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
 * The bytes a table adds to a batch besides its rows, those of the batch
 * itself included.
 * @param table - The table.
 * @param type - Its type.
 * @returns The bytes.
 */
const tableOverhead = (table: string, type: ContentType): number =>
  jsonBytes({ [table]: { _data: [], _type: type } });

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
 * Names every row above the size limit of a single row, or too large for a
 * batch of its own.
 * @param rows - The rows.
 * @param limits - The limits.
 * @returns One sentence per row that is too large.
 */
export const oversizedRows = (
  rows: TableRow[],
  limits: UploadLimits,
): string[] =>
  rows
    .map(({ table, type, row }) => ({
      table,
      row,
      bytes: jsonBytes(row),
      most: Math.min(
        limits.maxRowBytes,
        limits.maxBatchBytes - tableOverhead(table, type),
      ),
    }))
    .filter(({ bytes, most }) => bytes > most)
    .map(
      ({ table, row, bytes, most }) =>
        `Row "${row['_hash']}" of table "${table}" has ${bytes} bytes; ` +
        `the master accepts at most ${most}. ` +
        'Split the data into smaller rows.',
    );

// .............................................................................
/**
 * Cuts rows into batches below the limits of the master. Every row must be
 * small enough, see {@link oversizedRows}.
 * @param rows - The rows.
 * @param limits - The limits.
 * @returns The batches, each an Rljson object.
 */
export const cutBatches = (
  rows: TableRow[],
  limits: UploadLimits,
): Rljson[] => {
  const batches: Rljson[] = [];
  let batch: Rljson = {};
  let count = 0;
  let bytes = 0;

  for (const { table, type, row } of rows) {
    const rowBytes = jsonBytes(row) + 1;
    const overhead = tableOverhead(table, type);
    const added = rowBytes + (batch[table] ? 0 : overhead);
    if (
      count > 0 &&
      (count >= limits.maxBatchRows || bytes + added > limits.maxBatchBytes)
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
    bytes += rowBytes + (content._data.length === 1 ? overhead : 0);
  }

  if (count > 0) batches.push(batch);
  return batches;
};

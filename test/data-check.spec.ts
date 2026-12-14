// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { hip } from '@rljson/hash';
import { Json } from '@rljson/json';
import { Rljson, TableCfg } from '@rljson/rljson';

import { describe, expect, it } from 'vitest';

import { dataErrors } from '../src/data-check.ts';

// .............................................................................
const cfg = (isHead = false) =>
  hip<TableCfg>({
    key: 'notes',
    type: 'components',
    columns: ['_hash', 'id', 'text'].map((key) => ({
      key,
      type: 'string',
      titleLong: key,
      titleShort: key,
    })),
    isHead,
    isRoot: false,
    isShared: !isHead,
  });

/**
 * Data with one table notes.
 * @param rows - The rows of notes.
 * @param options - The type of the table and whether it is a head table.
 * @param options.type - The type of the table.
 * @param options.isHead - Whether the table is a head table.
 * @returns The data.
 */
const notes = (
  rows: Json[],
  options: { type?: string; isHead?: boolean } = {},
): Rljson => {
  const tableCfg = cfg(options.isHead);
  return {
    tableCfgs: { _type: 'tableCfgs', _data: [tableCfg] },
    notes: {
      _type: options.type ?? 'components',
      _tableCfg: tableCfg._hash,
      _data: rows.map((row) => hip(row)),
    },
  } as unknown as Rljson;
};

const charactersIn = (rljson: Rljson) =>
  dataErrors(rljson).charactersNotAllowed?.fields.map((f) => f.column) ?? [];

describe('dataErrors', () => {
  it('finds no error in complete rows', () => {
    expect(dataErrors(notes([{ id: 'a', text: 'b' }]))).toEqual({
      hasErrors: false,
    });
  });

  describe('missing fields', () => {
    it('reports a field that is missing or null', () => {
      const rljson = notes([{ id: 'a' }, { id: 'b', text: null }]);
      const rows = (rljson['notes'] as { _data: Json[] })._data;
      expect(dataErrors(rljson)).toEqual({
        hasErrors: true,
        missingFields: {
          error: 'Rows must give every column of their table a value',
          fields: [
            { table: 'notes', row: rows[0]!['_hash'], column: 'text' },
            { table: 'notes', row: rows[1]!['_hash'], column: 'text' },
          ],
        },
      });
    });

    it('leaves the id of a head row to the validator of Rljson', () => {
      const rljson = notes([{ text: 'a' }], { isHead: true });
      expect(dataErrors(rljson).hasErrors).toBe(false);
    });

    it('checks components tables only', () => {
      expect(dataErrors(notes([{}], { type: 'layers' })).hasErrors).toBe(false);
    });

    it('skips tables without a known definition', () => {
      expect(
        dataErrors({
          notes: { _type: 'components', _data: [{}] },
          more: { _type: 'components', _tableCfg: 'unknown', _data: [{}] },
          empty: { _type: 'components' },
        } as unknown as Rljson).hasErrors,
      ).toBe(false);
    });
  });

  describe('characters not allowed', () => {
    it('allows tab, line feed, carriage return and pairs of surrogates', () => {
      expect(charactersIn(notes([{ id: 'a', text: 'a\tb\nc\rd 😀' }]))).toEqual(
        [],
      );
    });

    it('reports control characters', () => {
      expect(charactersIn(notes([{ id: 'a', text: 'a\u0000' }]))).toEqual([
        'text',
      ]);
      expect(charactersIn(notes([{ id: 'a\u001f', text: 'b' }]))).toEqual([
        'id',
      ]);
    });

    it('reports surrogates that stand alone', () => {
      expect(charactersIn(notes([{ id: 'a', text: 'x\ud83d' }]))).toEqual([
        'text',
      ]);
      expect(charactersIn(notes([{ id: 'a', text: '\ude00x' }]))).toEqual([
        'text',
      ]);
    });

    it('looks into lists and objects of any table', () => {
      const rljson = {
        layers: {
          _type: 'layers',
          _data: [
            { add: { car: 'a\u0007' }, list: [1, null, ['b\u0007']] },
            { add: { car: 'ok' }, list: [1, null, true] },
          ],
        },
        _hash: 'skipped',
      } as unknown as Rljson;
      expect(charactersIn(rljson)).toEqual(['add', 'list']);
    });
  });
});

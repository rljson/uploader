// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { Json } from '@rljson/json';
import { Errors, Rljson, TableCfg } from '@rljson/rljson';

// .............................................................................
/** A field of a row, named by its table, the hash of the row and its column. */
export type FieldOfRow = {
  table: string;
  row: string;
  column: string;
};

/** The errors of {@link dataErrors}, in the form of the validator's. */
export type DataErrors = Errors & {
  missingFields?: { error: string; fields: FieldOfRow[] };
  charactersNotAllowed?: { error: string; fields: FieldOfRow[] };
};

// .............................................................................
/**
 * Tells whether a string holds a control character other than tab, line
 * feed and carriage return, or half of a surrogate pair that stands alone,
 * i.e. broken Unicode.
 * @param text - The string.
 * @returns True if a character is not allowed.
 */
const _stringHasCharacterNotAllowed = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      return true;
    }
    const isHigh = code >= 0xd800 && code <= 0xdbff;
    const isLow = code >= 0xdc00 && code <= 0xdfff;
    if (isLow) return true;
    if (isHigh) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    }
  }
  return false;
};

// .............................................................................
/**
 * Tells whether a value holds a string with a character that is not
 * allowed, in nested objects and lists too.
 * @param value - The value.
 * @returns True if a character is not allowed.
 */
const _hasCharacterNotAllowed = (value: unknown): boolean => {
  if (typeof value === 'string') return _stringHasCharacterNotAllowed(value);
  if (Array.isArray(value)) return value.some(_hasCharacterNotAllowed);
  if (value !== null && typeof value === 'object') {
    return Object.values(value).some(_hasCharacterNotAllowed);
  }
  return false;
};

// .............................................................................
/**
 * Checks what the validator of Rljson leaves open:
 *
 * - Every row of a components table gives each column of its table
 *   definition a value; a field that is missing or null is reported.
 *   Layers, cakes and the other built-in types have optional columns and
 *   are checked by the validator, as is the id of root and head rows.
 * - No string value of any row holds a control character other than tab,
 *   line feed and carriage return, or broken Unicode.
 * @param rljson - The data, its tables linked to their definitions.
 * @returns The errors.
 */
export const dataErrors = (rljson: Rljson): DataErrors => {
  const cfgs = (rljson['tableCfgs'] as { _data?: TableCfg[] } | undefined)
    ?._data;
  const cfgOf = new Map((cfgs ?? []).map((cfg) => [cfg._hash, cfg]));

  const missing: FieldOfRow[] = [];
  const characters: FieldOfRow[] = [];

  for (const [table, content] of Object.entries(rljson)) {
    if (table.startsWith('_')) continue;
    const { _data, _tableCfg, _type } = content as {
      _data?: Json[];
      _tableCfg?: string;
      _type?: string;
    };
    const cfg = _tableCfg === undefined ? undefined : cfgOf.get(_tableCfg);

    for (const row of _data ?? []) {
      const at = (column: string) => ({
        table,
        row: row['_hash'] as string,
        column,
      });

      for (const [column, value] of Object.entries(row)) {
        if (_hasCharacterNotAllowed(value)) characters.push(at(column));
      }

      if (_type !== 'components' || cfg === undefined) continue;
      // The id of a root or head row is checked by the validator of Rljson
      const idChecked = cfg.isRoot || cfg.isHead;
      for (const { key } of cfg.columns) {
        if (key === '_hash' || (key === 'id' && idChecked)) continue;
        if (row[key] === undefined || row[key] === null) missing.push(at(key));
      }
    }
  }

  const errors: DataErrors = { hasErrors: false };
  if (missing.length > 0) {
    errors.missingFields = {
      error: 'Rows must give every column of their table a value',
      fields: missing,
    };
  }
  if (characters.length > 0) {
    errors.charactersNotAllowed = {
      error: 'Values must not hold control characters or broken Unicode',
      fields: characters,
    };
  }
  errors.hasErrors = missing.length > 0 || characters.length > 0;
  return errors;
};

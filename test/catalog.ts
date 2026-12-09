// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { hip } from '@rljson/hash';
import { Json } from '@rljson/json';
import {
  ColumnCfg,
  createCakeTableCfg,
  createLayerTableCfg,
  createSliceIdsTableCfg,
  Rljson,
  TableCfg,
} from '@rljson/rljson';

// .............................................................................
const column = (key: string, type: ColumnCfg['type']): ColumnCfg => ({
  key,
  type,
  titleLong: key,
  titleShort: key,
});

/** The table definitions of a catalog. */
export const catalogCfgs = (): TableCfg[] =>
  [
    createSliceIdsTableCfg('carIds'),
    {
      key: 'prices',
      type: 'components',
      columns: [column('_hash', 'string'), column('price', 'number')],
      isHead: false,
      isRoot: false,
      isShared: true,
    } as TableCfg,
    createLayerTableCfg('priceLayers'),
    createCakeTableCfg('catalogs'),
  ].map((cfg) => hip(cfg) as TableCfg);

const ref = (row: Json): string => row['_hash'] as string;

// .............................................................................
/** A catalog: its data and the refs of its rows. */
export interface Catalog {
  /** The data, with its table definitions. */
  rljson: Rljson;

  /** The ref of the cake. */
  ref: string;

  /** The ref of the price layer. */
  layer: string;
}

// .............................................................................
/**
 * Builds a catalog that prices cars.
 * @param prices - The price of every car.
 * @returns The catalog.
 */
export const catalog = (prices: Record<string, number>): Catalog => {
  const cars = hip({ add: Object.keys(prices) });
  const priceRows = Object.values(prices).map((price) => hip({ price }));
  const assignments = Object.fromEntries(
    Object.keys(prices).map((car, i) => [car, ref(priceRows[i]!)]),
  );
  const layer = hip({
    sliceIdsTable: 'carIds',
    sliceIdsTableRow: ref(cars),
    componentsTable: 'prices',
    add: assignments,
  });
  const cake = hip({
    sliceIdsTable: 'carIds',
    sliceIdsRow: ref(cars),
    layers: { priceLayers: ref(layer) },
  });

  const unique = <T extends Json>(rows: T[]) => [
    ...new Map(rows.map((row) => [ref(row), row])).values(),
  ];

  const rljson = {
    tableCfgs: { _type: 'tableCfgs', _data: catalogCfgs() },
    carIds: { _type: 'sliceIds', _data: [cars] },
    prices: { _type: 'components', _data: unique(priceRows) },
    priceLayers: { _type: 'layers', _data: [layer] },
    catalogs: { _type: 'cakes', _data: [cake] },
  } as unknown as Rljson;

  return { rljson, ref: ref(cake), layer: ref(layer) };
};

/** The model year 2025. */
export const catalog2025 = (): Catalog =>
  catalog({ taycan: 100, macan: 80, cayenne: 120 });

/** The model year 2026: one price changed, one car dropped, one added. */
export const catalog2026 = (): Catalog =>
  catalog({ taycan: 110, macan: 80, ex90: 90 });

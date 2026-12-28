// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { rowsBetween } from '@rljson/db';
import { Edge } from '@rljson/edge';
import { Io, IoMem } from '@rljson/io';
import { Cake, Revision, Rljson, TableCfg } from '@rljson/rljson';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { defaultCliEnv, runCli } from '../src/cli.ts';
import { startMaster } from '../test/master.ts';

// .............................................................................
/** What the demo needs. */
export interface DemoOptions {
  /** The cars of the first model year. */
  cars: number;

  /** The number of model years. */
  years: number;

  /** The folder for the files and the local store of the uploader. */
  out: string;

  /** A master that is running already. Default: the demo starts one. */
  master?: string;

  /** The flat route of the master. */
  route: string;

  /** The socket.io path of the master. */
  path: string;

  /** Prints a line. */
  log: (line: string) => void;
}

/** A model year as a file. */
export interface DemoFile {
  /** The path of the file. */
  file: string;

  /** The id of the cake, e.g. "velora-cars-2030". */
  cake: string;

  /** The ref of the cake. */
  ref: string;

  /** The rows in the file, without the table definitions. */
  rows: number;
}

const rowsOf = <T>(rljson: Rljson, table: string): T[] =>
  (rljson[table] as unknown as { _data: T[] })._data;

const tablesOf = (rljson: Rljson): string[] =>
  Object.keys(rljson).filter((key) => !key.startsWith('_'));

// .............................................................................
/**
 * Generates a catalog with several model years and writes one file per year:
 * every row under its cake, and the definitions of the tables used.
 * @param options - The cars, the years and the folder.
 * @returns The files, the oldest year first.
 */
export const writeFiles = async (
  options: Pick<DemoOptions, 'cars' | 'years' | 'out'>,
): Promise<DemoFile[]> => {
  const { cars, years, out } = options;
  const { world } = await new Edge({
    manufacturers: { count: 1, catalogsPerManufacturer: 1 },
    catalogs: {
      carsPerCatalog: cars,
      startYear: 2030,
      revisions: {
        count: years - 1,
        addShare: 0.2,
        removeShare: 0.1,
        changeShare: 0.2,
      },
    },
    layers: { workshops: false, parts: false, cad: false },
  }).generate();
  const rljson = world as unknown as Rljson;
  const cfgs = rowsOf<TableCfg>(rljson, 'tableCfgs');

  const io = new IoMem();
  await io.init();
  await io.isReady();
  for (const tableCfg of cfgs) {
    // The store has this table itself
    if (tableCfg.key !== 'tableCfgs')
      await io.createOrExtendTable({ tableCfg });
  }
  for (const table of tablesOf(rljson)) {
    if (table === 'tableCfgs') continue;
    await io.write({ data: { [table]: rljson[table] } as Rljson });
  }

  mkdirSync(out, { recursive: true });
  const files: DemoFile[] = [];
  for (const cake of rowsOf<Cake>(rljson, 'catalogs')) {
    const ref = cake._hash as string;
    const rows = await rowsBetween(io, ref);
    const tables = tablesOf(rows);
    // The derived layers name the years before, but only this cake is uploaded
    const data = {
      tableCfgs: {
        _type: 'tableCfgs',
        _data: cfgs.filter((cfg) => tables.includes(cfg.key)),
      },
      ...rows,
    };
    const id = cake['id'] as string;
    const file = join(out, `${id}.json`);
    writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
    const count = tables.reduce((n, t) => n + rowsOf(rows, t).length, 0);
    files.push({ file, cake: id, ref, rows: count });
  }
  return files;
};

// .............................................................................
/**
 * Lists what the uploads left on a master.
 * @param io - The store of the master.
 * @returns One line per revision, the lowest version first.
 */
export const revisionLines = async (io: Io): Promise<string[]> => {
  const dump = await io.dumpTable({ table: 'revisions' });
  const revisions = rowsOf<Revision>(dump, 'revisions').sort(
    (a, b) => a.version! - b.version!,
  );
  return revisions.map(
    ({ version, id, successor, predecessor }) =>
      `version ${version} of "${id}": ${successor}, ` +
      (predecessor ? `built on ${predecessor}` : 'the first version'),
  );
};

// .............................................................................
/**
 * Runs the demo: generates the model years, uploads each with the command
 * line and lists what the master holds.
 * @param options - The options.
 * @returns The exit code of the first upload that failed, else 0.
 */
export const runDemo = async (options: DemoOptions): Promise<number> => {
  const { out, route, path, log } = options;

  const files = await writeFiles(options);
  log(`Generated ${files.length} model years in ${out}`);

  const own =
    options.master === undefined ? await startMaster(route, path) : undefined;
  const master = options.master ?? own!.url;
  log(`Master: ${master}`);

  try {
    for (const [i, { file, cake, rows }] of files.entries()) {
      log(`\n${cake}: ${rows} rows in the file`);
      const args = [
        ...[file, '--master', master, '--route', route, '--path', path],
        ...['--id', cake.replace(/-\d+$/, ''), '--version', `${i + 1}`],
        ...['--data-dir', join(out, 'uploader-cache')],
      ];
      const code = await runCli(args, { ...defaultCliEnv, log });
      if (code !== 0) return code;
    }

    if (own) {
      log('\nThe master holds:');
      for (const line of await revisionLines(own.io)) log(line);
    }
    return 0;
  } finally {
    await own?.stop();
  }
};

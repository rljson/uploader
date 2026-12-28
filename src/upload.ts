// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { deriveComponent, MissingRows, rowsBetween } from '@rljson/db';
import { hip, hsh } from '@rljson/hash';
import { Io, IoTools } from '@rljson/io';
import { Json } from '@rljson/json';
import { Revision, Rljson, TableCfg } from '@rljson/rljson';
import { GateAnswer, UploadLimits } from '@rljson/server';
import { validate } from '@rljson/validate';

import {
  cutBatches,
  jsonBytes,
  oversizedRows,
  TableRow,
  tableRows,
} from './batches.ts';
import { dataErrors } from './data-check.ts';
import { validationMessages } from './messages.ts';

// .............................................................................
/** Where an upload goes. */
export interface UploadTarget {
  /** The master's stores, read and written through its hub. */
  hub: Io;

  /** The local store: the data, the predecessor and what is derived. */
  local: Io;

  /** Announces a ref to the master and waits for its answer. */
  announce: (ref: string) => Promise<GateAnswer>;

  /** The limits of the master. */
  limits: UploadLimits;
}

// .............................................................................
/** What to upload. */
export interface UploadOptions {
  /** The table of the uploaded row, e.g. "catalogs". */
  table: string;

  /** The hash of the uploaded row in the data. */
  ref: string;

  /**
   * The version of the uploaded row, a whole number. With it, the upload
   * takes the revision with the next lower version as its predecessor and
   * writes a revision with this version. Without it, everything under the
   * row is sent and no revision is written.
   */
  version?: number;

  /** The id the revisions name, e.g. "velora-cars". Needed with a version. */
  id?: string;

  /**
   * The ref of the predecessor on the master. With it, the upload is derived
   * against this row and the revisions are not searched for one, so data
   * without revisions is derived too. With a version, the revision written
   * names this row as its predecessor.
   */
  previous?: string;

  /** The table of the revisions. Default "revisions". */
  revisionsTable?: string;

  /** The timestamp of the revision. Default: now. */
  timestamp?: number;

  /**
   * Checks and plans only: validates the data, reads the predecessor down
   * and works out what would be sent, but sends nothing.
   */
  check?: boolean;
}

// .............................................................................
/**
 * Why an upload failed: `data` when the data or the options are not valid,
 * `master` when the master refused the upload or could not be reached.
 */
export type UploadFailure = 'data' | 'master';

// .............................................................................
/** What an upload did. */
export interface UploadResult {
  /** True when the master holds the upload and relayed its ref. */
  ok: boolean;

  /** The ref of the uploaded row as derived against the predecessor. */
  ref?: string;

  /** The ref of the predecessor, when there was one. */
  predecessor?: string;

  /** The hash of the revision row written. */
  revision?: string;

  /** The rows sent. */
  rowsSent: number;

  /** The bytes sent, as JSON. */
  bytesSent: number;

  /** The rows the plan holds: sent, or to be sent with the option check. */
  rowsPlanned: number;

  /** The bytes of the plan, as JSON. */
  bytesPlanned: number;

  /** Why the upload failed; only when ok is false. */
  failure?: UploadFailure;

  /** One plain sentence per problem or notice. */
  messages: string[];
}

// .............................................................................
/** Stops an upload with a message for the user. */
class UploadStop extends Error {
  constructor(
    message: string,
    /** Why the upload stopped. */
    readonly failure: UploadFailure = 'master',
  ) {
    super(message);
  }
}

// .............................................................................
/**
 * The table definition of a revisions table, with the column `version`.
 * @param key - The key of the table.
 * @returns The definition.
 */
export const revisionsTableCfg = (key: string): TableCfg => {
  const column = (name: string, type: 'string' | 'number') => ({
    key: name,
    type,
    titleLong: name,
    titleShort: name,
  });
  return {
    key,
    type: 'revisions',
    columns: [
      column('_hash', 'string'),
      column('table', 'string'),
      column('predecessor', 'string'),
      column('successor', 'string'),
      column('timestamp', 'number'),
      column('id', 'string'),
      column('version', 'number'),
    ],
    isHead: false,
    isRoot: false,
    isShared: true,
  };
};

// .............................................................................
/**
 * The newest definition of every table of a store.
 * @param io - The store.
 * @returns The definitions by table.
 */
const _tableCfgs = async (io: Io): Promise<Map<string, TableCfg>> =>
  new Map((await new IoTools(io).tableCfgs()).map((cfg) => [cfg.key, cfg]));

// .............................................................................
/**
 * The hash of a table definition, computed again.
 * @param cfg - The definition.
 * @returns The hash.
 */
const _hashOf = (cfg: TableCfg): string =>
  hip(structuredClone(cfg), {
    updateExistingHashes: true,
    throwOnWrongHashes: false,
  })._hash as string;

// .............................................................................
/**
 * A copy of an object without its hash.
 * @param object - The object.
 * @returns The copy.
 */
const _withoutHash = (object: object): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...object };
  delete copy['_hash'];
  return copy;
};

// .............................................................................
/**
 * The table definitions in the data.
 * @param rljson - The data.
 * @returns The definitions, empty when the data has none.
 */
const _cfgsOf = (rljson: Rljson): TableCfg[] =>
  (rljson['tableCfgs'] as { _data?: TableCfg[] } | undefined)?._data ?? [];

// .............................................................................
/**
 * Names the tables with rows that carry no hash: rows are found by it.
 * @param rljson - The data.
 * @returns One sentence per table.
 */
const _rowsWithoutHash = (rljson: Rljson): string[] => {
  const messages: string[] = [];
  for (const [key, table] of Object.entries(rljson)) {
    if (key.startsWith('_')) continue;
    const rows = (table as { _data?: Json[] })._data;
    if (!Array.isArray(rows)) continue;
    const count = rows.filter((row) => !row['_hash']).length;
    if (count === 0) continue;
    messages.push(
      `${count} rows of table "${key}" have no hash. ` +
        'Write the hash of every row into the column "_hash".',
    );
  }
  return messages;
};

// .............................................................................
/**
 * The data with every table linked to its definition by key, so that the
 * validator checks the rows against the columns. A table that names a
 * definition already keeps it; a table without a definition in the data
 * stays as it is. The data and a linked table lose their own hashes, which
 * would no longer match; the hashes of the rows are still checked.
 * @param rljson - The data.
 * @returns The linked data; the data itself is not changed.
 */
const _linked = (rljson: Rljson): Rljson => {
  const byKey = new Map(_cfgsOf(rljson).map((cfg) => [cfg.key, cfg._hash]));
  // The hash of the data would no longer match either
  const linked = _withoutHash(rljson);
  for (const [key, table] of Object.entries(rljson)) {
    const cfg = byKey.get(key);
    const content = table as { _tableCfg?: string; _hash?: string };
    if (cfg === undefined || content._tableCfg !== undefined) continue;
    // The hash of the table would no longer match; its rows keep theirs
    linked[key] = { ..._withoutHash(content), _tableCfg: cfg };
  }
  return linked as Rljson;
};

// #############################################################################
/**
 * One upload: validates the data, reads the predecessor down from the
 * master, derives the data against it, sends what the master lacks and
 * announces the new ref.
 */
class Upload {
  private _rowsSent = 0;
  private _bytesSent = 0;
  private _rowsPlanned = 0;
  private _bytesPlanned = 0;
  private readonly _revisionsTable: string;
  private readonly _tablesCreated = new Set<string>();

  constructor(
    private readonly _target: UploadTarget,
    private readonly _options: UploadOptions,
  ) {
    this._revisionsTable = _options.revisionsTable ?? 'revisions';
  }

  // ...........................................................................
  async run(rljson: Rljson): Promise<UploadResult> {
    const { table, ref } = this._options;

    await this._check(rljson);
    await this._checkDefinitions(rljson);
    await this._import(rljson);

    const { predecessor, uploaded } = await this._predecessor();
    if (predecessor !== undefined) await this._syncDown(predecessor);

    const derived =
      predecessor === undefined
        ? ref
        : await this._derive(table, predecessor, ref);
    if (uploaded !== undefined && derived !== uploaded) {
      throw new UploadStop(
        `Version ${this._options.version} of "${this._options.id}" is on ` +
          `the master already ("${uploaded}"). Upload a new version.`,
      );
    }
    if (uploaded !== undefined || derived === predecessor) {
      // The master may still lack rows: an earlier upload was interrupted, or
      // the local store knows the predecessor from somewhere else
      if (!this._options.check) await this._announce(derived);
      const why =
        uploaded === undefined
          ? `The data equals its predecessor "${predecessor}".`
          : `Version ${this._options.version} of "${this._options.id}" is ` +
            'on the master already, with the same data.';
      return {
        ...this._result(
          true,
          this._rowsSent > 0 ? [] : [`${why} Nothing was sent.`],
        ),
        ref: derived,
        ...(predecessor === undefined ? {} : { predecessor }),
      };
    }

    const rows = tableRows(
      await rowsBetween(this._target.local, derived, predecessor),
    );
    const revision = await this._revision(predecessor, derived);
    if (revision) rows.push(revision);
    this._refuseOversized(rows);

    const batches = cutBatches(rows, this._target.limits);
    this._rowsPlanned = rows.length;
    this._bytesPlanned = batches.reduce((sum, b) => sum + jsonBytes(b), 0);
    if (this._options.check) {
      return {
        ...this._result(true, [
          `The check found ${rows.length} rows to send. Nothing was sent.`,
        ]),
        ref: derived,
        ...(predecessor === undefined ? {} : { predecessor }),
      };
    }

    await this._createTables(rows);
    await this._send(rows);
    await this._announce(derived);

    return {
      ...this._result(true, []),
      ref: derived,
      ...(predecessor === undefined ? {} : { predecessor }),
      ...(revision ? { revision: revision.row['_hash'] as string } : {}),
    };
  }

  // ...........................................................................
  /**
   * The result so far.
   * @param ok - Whether the upload succeeded.
   * @param messages - The messages.
   * @returns The result.
   */
  _result(
    ok: boolean,
    messages: string[],
    failure?: UploadFailure,
  ): UploadResult {
    return {
      ok,
      rowsSent: this._rowsSent,
      bytesSent: this._bytesSent,
      rowsPlanned: this._rowsPlanned,
      bytesPlanned: this._bytesPlanned,
      messages,
      ...(failure ? { failure } : {}),
    };
  }

  // ...........................................................................
  /**
   * Checks the data and the options before anything is written.
   * @param rljson - The data.
   */
  private async _check(rljson: Rljson) {
    const { table, ref, version, id, previous } = this._options;

    let invalid: string[];
    try {
      invalid = _rowsWithoutHash(rljson);
      if (invalid.length === 0) {
        const linked = _linked(rljson);
        invalid = validationMessages({
          ...(await validate(linked)),
          upload: dataErrors(linked),
        });
      }
    } catch (error) {
      invalid = [`The data is not valid Rljson: ${_messageOf(error)}`];
    }
    if (invalid.length > 0) throw new UploadStop(invalid.join('\n'), 'data');

    const rows = (rljson[table] as { _data?: Json[] } | undefined)?._data;
    if (!rows?.some((row) => row['_hash'] === ref)) {
      throw new UploadStop(
        `The data has no row "${ref}" in table "${table}". ` +
          'Name a row the data contains.',
        'data',
      );
    }

    if (version !== undefined) {
      if (!Number.isInteger(version) || version < 0) {
        throw new UploadStop(
          `The version ${version} is not a whole number. Give a whole number.`,
          'data',
        );
      }
      if (!id) {
        throw new UploadStop(
          'A version needs the id the revisions name, e.g. "velora-cars". ' +
            'Give the option id.',
          'data',
        );
      }
    }

    if (previous === '') {
      throw new UploadStop(
        'The predecessor is empty. Give the hash of a row on the master.',
        'data',
      );
    }

    this._refuseOversized(tableRows(rljson));
  }

  // ...........................................................................
  /**
   * Stops when a table has another definition on the master, before the data
   * reaches the local store: a store cannot take a definition back.
   * @param rljson - The data.
   */
  private async _checkDefinitions(rljson: Rljson) {
    const onMaster = await _tableCfgs(this._target.hub);
    const different = _cfgsOf(rljson)
      // The revisions in the data stay local
      .filter(({ key, type }) => type !== 'revisions' && onMaster.has(key))
      .filter((cfg) => _hashOf(cfg) !== _hashOf(onMaster.get(cfg.key)!))
      .map(
        ({ key }) =>
          `The table "${key}" has a different definition on the master. ` +
          'Use the definition of the master.',
      );
    if (different.length > 0) {
      throw new UploadStop(different.join('\n'), 'data');
    }
  }

  // ...........................................................................
  /**
   * Stops when a row is larger than the master accepts.
   * @param rows - The rows.
   */
  private _refuseOversized(rows: TableRow[]) {
    const oversized = oversizedRows(rows, this._target.limits);
    if (oversized.length > 0) {
      throw new UploadStop(oversized.join('\n'), 'data');
    }
  }

  // ...........................................................................
  /**
   * Writes the data into the local store.
   * @param rljson - The data.
   */
  private async _import(rljson: Rljson) {
    const { local } = this._target;
    for (const tableCfg of _cfgsOf(rljson)) {
      await local.createOrExtendTable({ tableCfg });
    }

    const data: Rljson = {};
    for (const [key, content] of Object.entries(rljson)) {
      if (key.startsWith('_') || key === 'tableCfgs') continue;
      data[key] = content;
    }
    await local.write({ data });
  }

  // ...........................................................................
  /**
   * Finds the predecessor: the option previous, or else the successor of the
   * revision with the next lower version. When the version is on the master
   * already, it is the predecessor of that revision.
   * @returns The ref of the predecessor, if any, and the ref the master has
   *   as this version, if any.
   */
  private async _predecessor(): Promise<{
    predecessor?: string;
    uploaded?: string;
  }> {
    const { version, previous } = this._options;
    if (version === undefined) return { predecessor: previous };

    // Reads through the master reach the local store too, and the data can
    // hold revisions: those are not on the master
    const { hub, local } = this._target;
    const own = new Set((await this._revisions(local)).map((r) => r._hash));
    const revisions = (await this._revisions(hub)).filter(
      (revision) => !own.has(revision._hash),
    );

    const same = revisions.find((revision) => revision.version === version);
    if (same) {
      return {
        predecessor: same.predecessor || undefined,
        uploaded: same.successor,
      };
    }
    if (previous !== undefined) return { predecessor: previous };

    const lower = revisions
      .filter((revision) => revision.version! < version)
      .sort((a, b) => b.version! - a.version!);
    return { predecessor: lower[0]?.successor };
  }

  // ...........................................................................
  /**
   * The revisions of the uploaded id that have a version.
   * @param io - The store to read.
   * @returns The revisions.
   */
  private async _revisions(io: Io): Promise<Revision[]> {
    const { table, id } = this._options;
    if (!(await io.tableExists(this._revisionsTable))) return [];
    const result = await io.readRows({
      table: this._revisionsTable,
      where: { table, id: id! },
    });
    return (
      result[this._revisionsTable]!._data as unknown as Revision[]
    ).filter((revision) => typeof revision.version === 'number');
  }

  // ...........................................................................
  /**
   * Reads every row under the predecessor the local store lacks from the
   * master.
   * @param predecessor - The ref of the predecessor.
   */
  private async _syncDown(predecessor: string) {
    const { hub, local } = this._target;

    const hubCfgs = await _tableCfgs(hub);
    for (const [key, tableCfg] of hubCfgs) {
      if (!(await local.tableExists(key))) {
        await local.createOrExtendTable({ tableCfg });
      }
    }

    // Every round reads rows the local store lacked, or stops: it ends.
    const missingRows = new MissingRows(local);
    for (;;) {
      const missing = await missingRows.of(predecessor);
      if (missing.length === 0) return;

      // Only the predecessor itself comes without a table: it is a row of
      // the uploaded table.
      const byTable = new Map<string, string[]>();
      for (const { table, hash } of missing) {
        const key = table ?? this._options.table;
        byTable.set(key, [...(byTable.get(key) ?? []), hash]);
      }

      for (const [table, hashes] of byTable) {
        const result = await hub.readRowsByHashes!({ table, hashes });
        const rows = result[table]!._data;
        if (rows.length < hashes.length) {
          throw new UploadStop(
            hashes.includes(predecessor)
              ? `The master lacks the predecessor "${predecessor}". ` +
                  'Upload the predecessor first.'
              : `The master lacks ${hashes.length - rows.length} rows of ` +
                  `table "${table}" under the predecessor ` +
                  `"${predecessor}". Upload the predecessor again.`,
          );
        }
        await local.write({
          data: {
            [table]: { _data: rows, _type: hubCfgs.get(table)!.type },
          } as Rljson,
        });
      }
    }
  }

  // ...........................................................................
  /**
   * Derives the uploaded row against the predecessor and keeps the rows the
   * derivation created in the local store.
   * @param table - The table of the row.
   * @param predecessor - The ref of the predecessor.
   * @param ref - The ref of the uploaded row.
   * @returns The ref of the derived row.
   */
  private async _derive(
    table: string,
    predecessor: string,
    ref: string,
  ): Promise<string> {
    const derived = await deriveComponent(
      this._target.local,
      table,
      predecessor,
      ref,
    );
    if (Object.keys(derived.rows).length > 0) {
      await this._target.local.write({ data: derived.rows });
    }
    return derived.ref;
  }

  // ...........................................................................
  /**
   * The revision of the upload. It is sent, but never kept in the local
   * store: reads through the master reach its connected clients too, so a
   * revision kept here would look like one the master has.
   * @param predecessor - The ref of the predecessor, if any.
   * @param successor - The ref of the derived row.
   * @returns The revision with its table, or undefined without a version.
   */
  private async _revision(predecessor: string | undefined, successor: string) {
    const { table, id, version, timestamp } = this._options;
    if (version === undefined) return undefined;

    // The definition of the table is kept: the tables are created on the
    // master with the local definitions
    const { local } = this._target;
    if (!(await local.tableExists(this._revisionsTable))) {
      await local.createOrExtendTable({
        tableCfg: revisionsTableCfg(this._revisionsTable),
      });
    }

    const revision: Revision = hsh({
      table,
      predecessor: predecessor ?? '',
      successor,
      timestamp: timestamp ?? Date.now(),
      id: id!,
      version,
    });
    const row: TableRow = {
      table: this._revisionsTable,
      type: 'revisions',
      row: revision,
    };
    return row;
  }

  // ...........................................................................
  /**
   * Creates the tables of the rows on the master, with the local
   * definitions. The master refuses a definition that differs from its own.
   * @param rows - The rows to send.
   */
  private async _createTables(rows: TableRow[]) {
    const cfgs = await _tableCfgs(this._target.local);
    for (const { table } of rows) {
      if (this._tablesCreated.has(table)) continue;
      this._tablesCreated.add(table);
      await this._target.hub.createOrExtendTable({
        tableCfg: cfgs.get(table)!,
      });
    }
  }

  // ...........................................................................
  /**
   * Sends rows in batches below the limits of the master.
   * @param rows - The rows.
   */
  private async _send(rows: TableRow[]) {
    for (const batch of cutBatches(rows, this._target.limits)) {
      await this._target.hub.write({ data: batch });
      this._rowsSent += tableRows(batch).length;
      this._bytesSent += jsonBytes(batch);
    }
  }

  // ...........................................................................
  /**
   * Announces the ref until the master holds it, sending what it reports
   * missing. Stops when it reports only rows it was sent already.
   * @param ref - The ref.
   */
  private async _announce(ref: string) {
    const reported = new Set<string>();
    for (;;) {
      const answer = await this._target.announce(ref);
      if (answer.held) return;
      if (answer.error !== undefined) {
        throw new UploadStop(
          `The master did not take "${ref}": ${answer.error}`,
        );
      }
      // Not held and no error: the master names what is missing. Only a row
      // in no table comes without one: it is the uploaded row.
      const missing = answer
        .missing!.map(({ table, hash }) => ({
          table: table ?? this._options.table,
          hash,
        }))
        .filter(({ table, hash }) => !reported.has(`${table}/${hash}`));
      if (missing.length === 0) {
        throw new UploadStop(
          `The master still lacks rows under "${ref}" after they were sent. ` +
            'Try again.',
        );
      }
      for (const { table, hash } of missing) reported.add(`${table}/${hash}`);
      await this._sendMissing(missing);
    }
  }

  // ...........................................................................
  /**
   * Sends the rows the master reported missing, from the local store.
   * @param missing - The missing rows.
   */
  private async _sendMissing(missing: { table: string; hash: string }[]) {
    const { local } = this._target;
    const cfgs = await _tableCfgs(local);
    const rows: TableRow[] = [];
    for (const { table, hash } of missing) {
      const result = await local.readRowsByHashes!({
        table,
        hashes: [hash],
      });
      for (const row of result[table]!._data) {
        rows.push({ table, type: cfgs.get(table)!.type, row });
      }
    }
    await this._createTables(rows);
    await this._send(rows);
  }
}

// .............................................................................
/**
 * The message of an error. Errors that crossed a socket arrive as plain
 * objects with a message.
 * @param error - The error.
 * @returns The message.
 */
const _messageOf = (error: unknown): string => {
  const message = (error as { message?: unknown } | undefined)?.message;
  return typeof message === 'string' ? message : String(error);
};

// .............................................................................
/**
 * Uploads a row and everything under it to a master, as a difference
 * against its predecessor. Never throws for invalid data: the problems are
 * in the messages of the result.
 * @param target - The master and the local store.
 * @param rljson - The data, with its table definitions.
 * @param options - What to upload.
 * @returns What the upload did.
 */
export const upload = async (
  target: UploadTarget,
  rljson: Rljson,
  options: UploadOptions,
): Promise<UploadResult> => {
  const run = new Upload(target, options);
  try {
    return await run.run(rljson);
  } catch (error) {
    const failure = error instanceof UploadStop ? error.failure : 'master';
    return run._result(false, [_messageOf(error)], failure);
  }
};

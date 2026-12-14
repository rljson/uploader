// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { deriveComponent, MissingRows, rowsBetween } from '@rljson/db';
import { hsh } from '@rljson/hash';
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

/** The most announcements of one ref. */
const maxAnnouncements = 5;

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
 * The data with every table linked to its definition by key, so that the
 * validator checks the rows against the columns. A table that names a
 * definition already keeps it; a table without a definition in the data
 * stays as it is. The data and a linked table lose their own hashes, which
 * would no longer match; the hashes of the rows are still checked.
 * @param rljson - The data.
 * @returns The linked data; the data itself is not changed.
 */
const _linked = (rljson: Rljson): Rljson => {
  const cfgs = (rljson['tableCfgs'] as { _data?: TableCfg[] } | undefined)
    ?._data;
  const byKey = new Map((cfgs ?? []).map((cfg) => [cfg.key, cfg._hash]));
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
    await this._import(rljson);

    const predecessor = await this._predecessor();
    if (predecessor !== undefined) await this._syncDown(predecessor);

    const derived =
      predecessor === undefined
        ? ref
        : await this._derive(table, predecessor, ref);
    if (derived === predecessor) {
      return {
        ...this._result(true, [
          `The data equals its predecessor "${predecessor}". Nothing was sent.`,
        ]),
        ref: derived,
        predecessor,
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
    const { table, ref, version, id } = this._options;

    const linked = _linked(rljson);
    const invalid = validationMessages({
      ...(await validate(linked)),
      upload: dataErrors(linked),
    });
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
      if (id === undefined) {
        throw new UploadStop(
          'A version needs the id the revisions name, e.g. "velora-cars". ' +
            'Give the option id.',
          'data',
        );
      }
    }

    this._refuseOversized(tableRows(rljson));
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
    const cfgs = (rljson['tableCfgs'] as { _data?: TableCfg[] } | undefined)
      ?._data;
    for (const tableCfg of cfgs ?? []) {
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
   * revision with the next lower version. Stops when the version is on the
   * master already.
   * @returns The ref of the predecessor, or undefined.
   */
  private async _predecessor(): Promise<string | undefined> {
    const { table, id, version, previous } = this._options;
    if (version === undefined) return previous;

    const { hub } = this._target;
    if (!(await hub.tableExists(this._revisionsTable))) return previous;

    const result = await hub.readRows({
      table: this._revisionsTable,
      where: { table, id: id! },
    });
    const revisions = (
      result[this._revisionsTable]!._data as unknown as Revision[]
    ).filter((revision) => typeof revision.version === 'number');

    const same = revisions.find((revision) => revision.version === version);
    if (same) {
      throw new UploadStop(
        `Version ${version} of "${id}" is on the master already ` +
          `("${same.successor}"). Upload a new version.`,
      );
    }

    if (previous !== undefined) return previous;

    const lower = revisions
      .filter((revision) => revision.version! < version)
      .sort((a, b) => b.version! - a.version!);
    return lower[0]?.successor;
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
    const tables = new Set(rows.map(({ table }) => table));
    for (const table of tables) {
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
   * missing.
   * @param ref - The ref.
   */
  private async _announce(ref: string) {
    for (let round = 0; round < maxAnnouncements; round++) {
      const answer = await this._target.announce(ref);
      if (answer.held) return;
      if (answer.error !== undefined) {
        throw new UploadStop(
          `The master did not take "${ref}": ${answer.error}`,
        );
      }
      // Not held and no error: the master names what is missing.
      await this._sendMissing(answer.missing!);
    }
    throw new UploadStop(
      `The master still lacks rows under "${ref}" after ` +
        `${maxAnnouncements} announcements.`,
    );
  }

  // ...........................................................................
  /**
   * Sends the rows the master reported missing, from the local store.
   * @param missing - The missing rows.
   */
  private async _sendMissing(missing: NonNullable<GateAnswer['missing']>) {
    const { local } = this._target;
    const cfgs = await _tableCfgs(local);
    const rows: TableRow[] = [];
    for (const { table, hash } of missing) {
      const result = await local.readRowsByHashes!({
        table: table!,
        hashes: [hash],
      });
      for (const row of result[table!]!._data) {
        rows.push({ table: table!, type: cfgs.get(table!)!.type, row });
      }
    }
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

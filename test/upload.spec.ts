// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { BsMem } from '@rljson/bs';
import { MissingRows } from '@rljson/db';
import { hip, rmhsh } from '@rljson/hash';
import { createSocketPair, Io, IoMem } from '@rljson/io';
import { Json } from '@rljson/json';
import { Layer, Revision, Rljson, Route, TableCfg } from '@rljson/rljson';
import { Client, GateAnswer, Server, uploadLimits } from '@rljson/server';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { revisionsTableCfg, upload, UploadTarget } from '../src/upload.ts';
import { Uploader } from '../src/uploader.ts';
import { expectGolden } from './setup/goldens.ts';
import {
  Catalog,
  catalog,
  catalog2025,
  catalog2026,
  catalogCfgs,
} from './catalog.ts';

// .............................................................................
let uploader: Uploader;
let master: Server;
let masterIo: Io;
let tearDowns: (() => Promise<void> | void)[];

beforeEach(async () => {
  ({ uploader, master, masterIo } = await Uploader.example());
  tearDowns = [() => uploader.client.tearDown(), () => master.tearDown()];
});

afterEach(async () => {
  for (const tearDown of tearDowns.reverse()) await tearDown();
});

const rowsOf = async (io: Io, table: string): Promise<Json[]> =>
  ((await io.dumpTable({ table }))[table] as { _data: Json[] })._data;

const openIo = async (): Promise<IoMem> => {
  const io = new IoMem();
  await io.init();
  await io.isReady();
  return io;
};

/**
 * A second uploader on the same master, with a local store of its own.
 * @returns The uploader.
 */
const secondUploader = async (): Promise<Uploader> => {
  const [masterSide, clientSide] = createSocketPair();
  masterSide.connect();
  await master.addSocket(masterSide);
  const local = await openIo();
  const client = new Client(
    clientSide,
    local,
    new BsMem(),
    Route.fromFlat('catalogs'),
  );
  await client.init();
  tearDowns.push(() => client.tearDown());
  return new Uploader({ client, local });
};

const uploadVersion = (
  data: Catalog,
  version: number,
  by: Uploader = uploader,
) =>
  by.upload(data.rljson, {
    table: 'catalogs',
    ref: data.ref,
    id: 'velora',
    version,
    timestamp: 1_000 * version,
  });

/**
 * The target of the example uploader, with an announce that can be changed.
 * @param announce - Replaces the announce of the client.
 * @returns The target.
 */
const targetOf = (
  announce: (
    ref: string,
    real: (ref: string) => Promise<GateAnswer>,
  ) => Promise<GateAnswer>,
): UploadTarget => {
  const client = uploader.client;
  return {
    hub: client.peerStores.io!,
    local: (uploader as unknown as { _options: { local: Io } })._options.local,
    announce: (ref) => announce(ref, (r) => client.announce(r)),
    limits: uploader.limits,
  };
};

// .............................................................................
describe('upload', () => {
  describe('the first version', () => {
    it('sends everything and writes a revision', async () => {
      const data = catalog2025();
      const result = await uploadVersion(data, 1);

      expect(result.messages).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.ref).toBe(data.ref);
      expect(result.predecessor).toBeUndefined();
      expect(result.rowsSent).toBe(7);
      expect(result.bytesSent).toBeGreaterThan(0);
      expect(await new MissingRows(masterIo).holds(data.ref)).toBe(true);

      const revisions = (await rowsOf(masterIo, 'revisions')) as Revision[];
      expect(revisions).toEqual([
        expect.objectContaining({
          table: 'catalogs',
          id: 'velora',
          predecessor: '',
          successor: data.ref,
          version: 1,
          timestamp: 1_000,
          _hash: result.revision,
        }),
      ]);
    });

    it('relays the ref to the other clients of the master', async () => {
      const relayed: string[] = [];
      const [masterSide, observer] = createSocketPair();
      masterSide.connect();
      await master.addSocket(masterSide);
      observer.on('/catalogs', (payload: { r: string }) =>
        relayed.push(payload.r),
      );

      const data = catalog2025();
      await uploadVersion(data, 1);

      expect(relayed).toEqual([data.ref]);
    });
  });

  describe('the next version', () => {
    it('is derived against the predecessor and sends the difference', async () => {
      const first = await uploadVersion(catalog2025(), 1);
      const before = catalog2025();
      const result = await uploadVersion(catalog2026(), 2);

      expect(result.messages).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.predecessor).toBe(before.ref);
      expect(result.rowsSent).toBeLessThan(first.rowsSent + 2);
      expect(await new MissingRows(masterIo).holds(result.ref!)).toBe(true);

      const layers = (await rowsOf(masterIo, 'priceLayers')) as Layer[];
      const derived = layers.find((layer) => layer.base === before.layer)!;
      expect(
        Object.keys(derived.add).filter((k) => !k.startsWith('_')),
      ).toEqual(['taycan', 'ex90']);
      expect(
        Object.keys(derived.remove ?? {}).filter((k) => !k.startsWith('_')),
      ).toEqual(['cayenne']);

      const revisions = (await rowsOf(masterIo, 'revisions')) as Revision[];
      expect(revisions.find((r) => r.version === 2)).toMatchObject({
        predecessor: before.ref,
        successor: result.ref,
      });
    });

    it('takes the next lower version, not the newest', async () => {
      await uploadVersion(catalog2025(), 1);
      const three = await uploadVersion(catalog2026(), 3);
      const two = await uploadVersion(catalog2026(), 2);

      expect(three.predecessor).toBe(catalog2025().ref);
      expect(two.ok).toBe(true);
      expect(two.predecessor).toBe(catalog2025().ref);
      expect(two.ref).toBe(three.ref);
    });

    it('takes the highest of several lower versions', async () => {
      await uploadVersion(catalog2025(), 1);
      const two = await uploadVersion(catalog2026(), 2);
      const three = await uploadVersion(catalog({ taycan: 120, ex90: 95 }), 3);

      expect(three.ok).toBe(true);
      expect(three.predecessor).toBe(two.ref);
    });

    it('reads the predecessor down into an empty local store', async () => {
      await uploadVersion(catalog2025(), 1);
      // A table of the master the new data does not use
      await masterIo.createOrExtendTable({
        tableCfg: { ...catalogCfgs()[1]!, key: 'notes', _hash: undefined },
      });
      const fresh = await secondUploader();

      const result = await uploadVersion(catalog2026(), 2, fresh);

      expect(result.messages).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.predecessor).toBe(catalog2025().ref);
      expect(await new MissingRows(masterIo).holds(result.ref!)).toBe(true);
    });

    it('sends nothing when the data equals its predecessor', async () => {
      await uploadVersion(catalog2025(), 1);
      const result = await uploadVersion(catalog2025(), 2);

      expect(result).toEqual({
        ok: true,
        ref: catalog2025().ref,
        predecessor: catalog2025().ref,
        rowsSent: 0,
        bytesSent: 0,
        rowsPlanned: 0,
        bytesPlanned: 0,
        messages: [
          `The data equals its predecessor "${catalog2025().ref}". ` +
            'Nothing was sent.',
        ],
      });
    });

    it('refuses a version the master has', async () => {
      await uploadVersion(catalog2025(), 1);
      const result = await uploadVersion(catalog2026(), 1);

      expect(result.ok).toBe(false);
      expect(result.failure).toBe('master');
      expect(result.messages).toEqual([
        `Version 1 of "velora" is on the master already ` +
          `("${catalog2025().ref}"). Upload a new version.`,
      ]);
    });

    it('continues an upload that was interrupted', async () => {
      const data = catalog2025();
      const options = {
        table: 'catalogs',
        ref: data.ref,
        id: 'velora',
        version: 1,
      };
      const lost = targetOf(() => Promise.reject(new Error('gone')));
      expect((await upload(lost, data.rljson, options)).ok).toBe(false);

      const again = await uploader.upload(data.rljson, options);
      expect(again).toMatchObject({
        ok: true,
        ref: data.ref,
        rowsSent: 0,
        messages: [
          'Version 1 of "velora" is on the master already, with the same ' +
            'data. Nothing was sent.',
        ],
      });
      expect(await rowsOf(masterIo, 'revisions')).toHaveLength(1);
    });

    it('continues the upload of a derived version', async () => {
      await uploadVersion(catalog2025(), 1);
      const first = await uploadVersion(catalog2026(), 2);
      const again = await uploadVersion(
        catalog2026(),
        2,
        await secondUploader(),
      );
      expect(again).toMatchObject({
        ok: true,
        ref: first.ref,
        predecessor: catalog2025().ref,
        rowsSent: 0,
      });
    });

    it('does not take the revisions in the data for those of the master', async () => {
      const data = catalog2025();
      const revision = hip({
        table: 'catalogs',
        id: 'velora',
        version: 1,
        predecessor: '',
        successor: data.ref,
        timestamp: 1,
      });
      const rljson = {
        ...data.rljson,
        tableCfgs: {
          _type: 'tableCfgs',
          _data: [...catalogCfgs(), hip(revisionsTableCfg('revisions'))],
        },
        revisions: { _type: 'revisions', _data: [revision] },
      } as unknown as Rljson;

      const result = await uploadVersion({ ...data, rljson }, 1);
      expect(result.messages).toEqual([]);
      expect(result.rowsSent).toBe(7);
    });

    it('ignores revisions without a version', async () => {
      const unversioned = hip({
        table: 'catalogs',
        predecessor: 'p',
        successor: 's',
        timestamp: 1,
        id: 'velora',
      });
      await masterIo.write({
        data: {
          revisions: { _type: 'revisions', _data: [unversioned] },
        } as Rljson,
      });

      const result = await uploadVersion(catalog2025(), 1);

      expect(result.predecessor).toBeUndefined();
      expect(result.ok).toBe(true);
    });
  });

  describe('the option check', () => {
    it('plans the difference and sends nothing', async () => {
      const first = await uploadVersion(catalog2025(), 1);
      const data = catalog2026();

      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        id: 'velora',
        version: 2,
        timestamp: 2_000,
        check: true,
      });

      expect(result.ok).toBe(true);
      expect(result.failure).toBeUndefined();
      expect(result.predecessor).toBe(first.ref);
      expect(result.rowsSent).toBe(0);
      expect(result.rowsPlanned).toBeGreaterThan(0);
      expect(result.bytesPlanned).toBeGreaterThan(0);
      expect(result.revision).toBeUndefined();
      expect(result.messages).toEqual([
        `The check found ${result.rowsPlanned} rows to send. Nothing was sent.`,
      ]);
      expect(await new MissingRows(masterIo).holds(result.ref!)).toBe(false);
      expect(await rowsOf(masterIo, 'revisions')).toHaveLength(1);

      // The real upload sends what the check planned
      const sent = await uploadVersion(data, 2);
      expect(sent.rowsPlanned).toBe(result.rowsPlanned);
      expect(sent.rowsSent).toBe(result.rowsPlanned);
      expect(sent.bytesSent).toBe(result.bytesPlanned);
    });

    it('plans the first version without a predecessor', async () => {
      const data = catalog2025();
      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        check: true,
      });

      expect(result.ok).toBe(true);
      expect(result.predecessor).toBeUndefined();
      // One row less than with a version: no revision row
      expect(result.rowsPlanned).toBe(6);
    });
  });

  describe('a revisions table of its own', () => {
    it('is created on the master with a version column', async () => {
      const data = catalog2025();
      const before = Date.now();
      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        id: 'velora',
        version: 1,
        revisionsTable: 'catalogRevisions',
      });

      expect(result.ok).toBe(true);
      const [revision] = (await rowsOf(
        masterIo,
        'catalogRevisions',
      )) as Revision[];
      expect(revision!.version).toBe(1);
      expect(revision!.timestamp).toBeGreaterThanOrEqual(before);
    });
  });

  describe('without a version', () => {
    it('sends everything and writes no revision', async () => {
      const data = catalog2025();
      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
      });

      expect(result.ok).toBe(true);
      expect(result.revision).toBeUndefined();
      expect(await rowsOf(masterIo, 'revisions')).toEqual([]);
    });
  });

  describe('the option previous', () => {
    const uploadWhole = (data: Catalog) =>
      uploader.upload(data.rljson, { table: 'catalogs', ref: data.ref });

    it('derives against the row it names, without any revisions', async () => {
      const first = await uploadWhole(catalog2025());
      const before = catalog2025();
      const data = catalog2026();

      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        previous: before.ref,
      });

      expect(result.messages).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.predecessor).toBe(before.ref);
      expect(result.ref).not.toBe(data.ref);
      expect(result.rowsSent).toBeLessThan(first.rowsSent);
      expect(result.revision).toBeUndefined();
      expect(await rowsOf(masterIo, 'revisions')).toEqual([]);
      expect(await new MissingRows(masterIo).holds(result.ref!)).toBe(true);

      const layers = (await rowsOf(masterIo, 'priceLayers')) as Layer[];
      expect(layers.some((layer) => layer.base === before.layer)).toBe(true);
    });

    it('names the row as predecessor in the revision of a version', async () => {
      await uploadWhole(catalog2025());
      const data = catalog2026();

      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        id: 'velora',
        version: 1,
        previous: catalog2025().ref,
      });

      expect(result.ok).toBe(true);
      expect(result.predecessor).toBe(catalog2025().ref);
      const revisions = (await rowsOf(masterIo, 'revisions')) as Revision[];
      expect(revisions).toEqual([
        expect.objectContaining({
          version: 1,
          predecessor: catalog2025().ref,
          successor: result.ref,
        }),
      ]);
    });

    it('wins over the next lower version', async () => {
      await uploadVersion(catalog2025(), 1);
      const two = await uploadVersion(catalog2026(), 2);
      const data = catalog({ taycan: 120, ex90: 95 });

      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        id: 'velora',
        version: 3,
        previous: catalog2025().ref,
      });

      expect(result.ok).toBe(true);
      expect(result.predecessor).toBe(catalog2025().ref);
      expect(result.predecessor).not.toBe(two.ref);
    });

    it('still refuses a version the master has', async () => {
      await uploadVersion(catalog2025(), 1);
      const data = catalog2026();

      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        id: 'velora',
        version: 1,
        previous: catalog2025().ref,
      });

      expect(result.ok).toBe(false);
      expect(result.messages[0]).toMatch(/^Version 1 of "velora" is on/);
    });

    it('sends the data when only the local store has the row it names', async () => {
      const data = catalog2025();
      const { local } = targetOf((ref, real) => real(ref));
      for (const tableCfg of catalogCfgs()) {
        await local.createOrExtendTable({ tableCfg });
      }
      const rows = { ...data.rljson };
      delete (rows as Record<string, unknown>)['tableCfgs'];
      await local.write({ data: rows });

      // One row per batch and answer: more rounds than a fixed number
      const small = uploadLimits({ maxBatchRows: 1 });
      const target = targetOf(async (ref, real) => {
        const answer = await real(ref);
        return { ...answer, missing: answer.missing?.slice(0, 1) };
      });
      const result = await upload({ ...target, limits: small }, data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        previous: data.ref,
      });

      expect(result.messages).toEqual([]);
      expect(result.rowsSent).toBe(6);
      expect(await new MissingRows(masterIo).holds(data.ref)).toBe(true);
    });

    it('sends nothing in a check when the data equals the row it names', async () => {
      await uploadVersion(catalog2025(), 1);
      const data = catalog2025();
      const target = targetOf(() => Promise.reject(new Error('announced')));
      const result = await upload(target, data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        previous: data.ref,
        check: true,
      });
      expect(result.ok).toBe(true);
    });

    it('refuses an empty name', async () => {
      const data = catalog2025();
      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        previous: '',
      });
      expect(result.failure).toBe('data');
      expect(result.messages).toEqual([
        'The predecessor is empty. Give the hash of a row on the master.',
      ]);
    });

    it('stops when the master lacks the row it names', async () => {
      const data = catalog2026();

      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        previous: 'lost',
      });

      expect(result.ok).toBe(false);
      expect(result.failure).toBe('master');
      expect(result.messages).toEqual([
        'The master lacks the predecessor "lost". ' +
          'Upload the predecessor first.',
      ]);
    });
  });

  describe('data without table definitions', () => {
    it('uses the definitions the local store has', async () => {
      await uploadVersion(catalog2025(), 1);
      const data = catalog2026();
      const rows = { ...data.rljson } as Record<string, unknown>;
      delete rows['tableCfgs'];

      const result = await uploader.upload(rows as Rljson, {
        table: 'catalogs',
        ref: data.ref,
        id: 'velora',
        version: 2,
      });

      expect(result.messages).toEqual([]);
      expect(result.ok).toBe(true);
    });
  });

  describe('refuses before anything is sent', () => {
    it('invalid data, in plain sentences', async () => {
      const data = catalog2025();
      const rljson = {
        ...data.rljson,
        priceLayers: { _type: 'layers', _data: [] },
      } as unknown as Rljson;

      const result = await uploader.upload(rljson, {
        table: 'catalogs',
        ref: data.ref,
      });

      expect(result.ok).toBe(false);
      expect(result.failure).toBe('data');
      expect(result.rowsSent).toBe(0);
      expect(result.messages[0]).toMatch(/^Some /);
    });

    describe('rows that do not match their table definition', () => {
      /**
       * The catalog of 2025, changed and hashed again.
       * @param change - Changes the data.
       * @returns The result of the upload.
       */
      const uploadChanged = async (change: (data: Json) => void) => {
        const data = JSON.parse(JSON.stringify(catalog2025().rljson)) as Json;
        change(data);
        const rljson = hip(data, {
          updateExistingHashes: true,
          throwOnWrongHashes: false,
        }) as unknown as Rljson;
        const cake = (rljson['catalogs'] as { _data: Json[] })._data[0]!;
        return uploader.upload(rljson, {
          table: 'catalogs',
          ref: cake['_hash'] as string,
        });
      };

      const pricesOf = (data: Json) =>
        (data['prices'] as { _data: Json[] })._data;

      const expectRefused = async (
        result: Awaited<ReturnType<typeof uploadChanged>>,
        sentence: string,
        golden: string,
      ) => {
        expect(result.ok).toBe(false);
        expect(result.failure).toBe('data');
        expect(result.rowsSent).toBe(0);
        expect(result.messages).toEqual([
          expect.stringMatching(new RegExp(`^${sentence}\\. Details: `)),
        ]);
        expect(await new MissingRows(masterIo).holds(catalog2025().ref)).toBe(
          false,
        );
        await expectGolden(`validation/${golden}.txt`).toBe(
          result.messages.join('\n') + '\n',
        );
      };

      it('a field the definition does not know', async () => {
        const result = await uploadChanged((data) => {
          pricesOf(data).push({ price: 1, color: 'red' });
        });
        await expectRefused(
          result,
          'Some rows have fields the table definition does not know. ' +
            'Add the columns to the definition or remove the fields',
          'additional-field',
        );
        expect(result.messages[0]).toContain('"column":"color"');
      });

      /**
       * Adds a components table with a definition of its own.
       * @param data - The data to change.
       * @param key - The key of the table.
       * @param columns - The columns besides _hash.
       * @param rows - The rows.
       * @param isHead - Whether the table is a head table.
       */
      const addTable = (
        data: Json,
        key: string,
        columns: string[],
        rows: Json[],
        isHead = false,
      ) => {
        const cfg = hip<TableCfg>({
          key,
          type: 'components',
          columns: ['_hash', ...columns].map((column) => ({
            key: column,
            type: 'string',
            titleLong: column,
            titleShort: column,
          })),
          isHead,
          isRoot: false,
          isShared: !isHead,
        });
        (data['tableCfgs'] as { _data: Json[] })._data.push(cfg);
        data[key] = {
          _type: 'components',
          _tableCfg: cfg._hash,
          _data: rows,
        };
      };

      it('a field the row leaves out', async () => {
        const result = await uploadChanged((data) => {
          pricesOf(data).push({});
        });
        await expectRefused(
          result,
          'Some rows leave fields of their table empty. ' +
            'Give every column a value',
          'missing-field',
        );
        expect(result.messages[0]).toContain('"column":"price"');
      });

      it('a head row without its primary key id', async () => {
        const result = await uploadChanged((data) => {
          addTable(data, 'brands', ['id', 'name'], [{ name: 'Velora' }], true);
        });
        await expectRefused(
          result,
          'Some rows of root or head tables have no id. ' +
            'Give every row an id',
          'missing-primary-key',
        );
        expect(result.messages[0]).toContain('"table":"brands"');
      });

      it('a control character in a value', async () => {
        const result = await uploadChanged((data) => {
          addTable(data, 'notes', ['text'], [{ text: 'bell\u0007' }]);
        });
        await expectRefused(
          result,
          'Some values hold control characters or broken Unicode. ' +
            'Remove these characters',
          'character-not-allowed',
        );
        expect(result.messages[0]).toContain('"column":"text"');
      });

      it('a value of the wrong type', async () => {
        const result = await uploadChanged((data) => {
          pricesOf(data).push({ price: 'cheap' });
        });
        await expectRefused(
          result,
          'Some rows do not match the columns of their table. ' +
            'Fix the rows or the table definition',
          'wrong-type',
        );
        expect(result.messages[0]).toContain('"column":"price"');
      });

      it('a column name that is not lowerCamelCase', async () => {
        const result = await uploadChanged((data) => {
          pricesOf(data).push({ 'pri ce': 1, price: 1 });
        });
        await expectRefused(
          result,
          'Some column names are not written in lowerCamelCase. ' +
            'Rename the columns',
          'column-not-lower-camel-case',
        );
      });

      it('a definition the table names but the data lacks', async () => {
        const result = await uploadChanged((data) => {
          (data['prices'] as Json)['_tableCfg'] = 'missingCfg';
        });
        await expectRefused(
          result,
          'Some tables point to a table definition that is not there. ' +
            'Add the definition to tableCfgs',
          'definition-missing',
        );
      });

      it('a layer that assigns a component the data lacks', async () => {
        const result = await uploadChanged((data) => {
          const layer = (data['priceLayers'] as { _data: Layer[] })._data[0]!;
          layer.add['taycan'] = 'missingComponent';
        });
        await expectRefused(
          result,
          'Some layers assign components that are not there. ' +
            'Add the components',
          'link-not-resolved',
        );
      });

      it('an empty remove', async () => {
        const result = await uploadChanged((data) => {
          const ids = (data['carIds'] as { _data: Json[] })._data[0]!;
          ids['remove'] = [];
          const layer = (data['priceLayers'] as { _data: Json[] })._data[0]!;
          layer['remove'] = {};
        });
        await expectRefused(
          result,
          'Some rows have an empty "remove". ' +
            'Leave "remove" out when nothing is removed',
          'empty-remove',
        );
      });

      it('a derived row that changes nothing', async () => {
        const result = await uploadChanged((data) => {
          const ids = (data['carIds'] as { _data: Json[] })._data;
          ids.push({ base: ids[0]!['_hash'] as string, add: [] });
        });
        await expectRefused(
          result,
          'Some rows have a base but add and remove nothing. ' +
            'Use the base instead',
          'derived-row-changes-nothing',
        );
      });
    });

    it('rows without a hash', async () => {
      const data = catalog2025();
      const rljson = rmhsh(data.rljson as unknown as Json) as Rljson;
      const result = await uploader.upload(rljson, {
        table: 'catalogs',
        ref: undefined as unknown as string,
      });
      expect(result.ok).toBe(false);
      expect(result.failure).toBe('data');
      expect(result.messages[0]).toContain(
        '1 rows of table "catalogs" have no hash. ' +
          'Write the hash of every row into the column "_hash".',
      );
    });

    it('data that is no Rljson', async () => {
      for (const broken of [
        { catalogs: { _data: [null] } },
        { catalogs: null },
        { tableCfgs: null },
      ]) {
        const result = await uploader.upload(broken as unknown as Rljson, {
          table: 'catalogs',
          ref: 'x',
        });
        expect(result.failure).toBe('data');
        expect(result.messages[0]).toMatch(/^The data is not valid Rljson: /);
      }
    });

    it('a table whose rows are no list', async () => {
      const result = await uploader.upload(
        { catalogs: { _type: 'cakes', _data: {} } } as unknown as Rljson,
        { table: 'catalogs', ref: 'x' },
      );
      expect(result.failure).toBe('data');
      expect(result.messages).toHaveLength(1);
    });

    it('a ref the data does not contain', async () => {
      const result = await uploader.upload(catalog2025().rljson, {
        table: 'catalogs',
        ref: 'unknown',
      });

      expect(result.messages).toEqual([
        'The data has no row "unknown" in table "catalogs". ' +
          'Name a row the data contains.',
      ]);
    });

    it('a table the data does not contain', async () => {
      const result = await uploader.upload(catalog2025().rljson, {
        table: 'unknownTable',
        ref: 'unknown',
      });

      expect(result.ok).toBe(false);
    });

    it('a version that is not a whole number', async () => {
      const data = catalog2025();
      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        id: 'velora',
        version: 1.5,
      });

      expect(result.messages).toEqual([
        'The version 1.5 is not a whole number. Give a whole number.',
      ]);
    });

    it('a version without an id', async () => {
      const data = catalog2025();
      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
        version: 1,
      });

      expect(result.messages[0]).toMatch(/^A version needs the id/);
    });

    it('a row larger than the master accepts', async () => {
      const { uploader: small, master: smallMaster } = await Uploader.example({
        limits: { maxRowBytes: 50 },
      });
      tearDowns.push(
        () => small.client.tearDown(),
        () => smallMaster.tearDown(),
      );
      const data = catalog2025();

      const result = await small.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
      });

      expect(result.ok).toBe(false);
      expect(result.failure).toBe('data');
      expect(result.messages[0]).toMatch(
        /^Row ".*" of table ".*" has \d+ bytes; the master accepts at most 50/,
      );
    });
  });

  describe('a predecessor stored with an empty remove', () => {
    it('is synced down and derived against', async () => {
      // 2025 as it was written before: the validator refuses it today
      const { rljson } = catalog2025();
      const rows = (table: string) =>
        (rljson[table] as unknown as { _data: Json[] })._data;
      const oldIds = hip<Json>({ ...rmhsh(rows('carIds')[0]!), remove: [] });
      const oldLayer = hip<Json>({
        ...rmhsh(rows('priceLayers')[0]!),
        sliceIdsTableRow: oldIds['_hash'] as string,
        remove: {},
      });
      const oldCake = hip<Json>({
        sliceIdsTable: 'carIds',
        sliceIdsRow: oldIds['_hash'] as string,
        layers: { priceLayers: oldLayer['_hash'] as string },
      });
      for (const tableCfg of catalogCfgs()) {
        await masterIo.createOrExtendTable({ tableCfg });
      }
      await masterIo.write({
        data: {
          carIds: { _type: 'sliceIds', _data: [oldIds] },
          prices: rljson['prices'],
          priceLayers: { _type: 'layers', _data: [oldLayer] },
          catalogs: { _type: 'cakes', _data: [oldCake] },
        } as unknown as Rljson,
      });

      const next = catalog2026();
      const result = await uploader.upload(next.rljson, {
        table: 'catalogs',
        ref: next.ref,
        previous: oldCake['_hash'] as string,
      });

      expect(result.messages).toEqual([]);
      expect(result.ok).toBe(true);
      expect(await new MissingRows(masterIo).holds(result.ref!)).toBe(true);
      const ids = await rowsOf(masterIo, 'carIds');
      expect(ids).toHaveLength(2);
      expect(ids.find((row) => row['base'])).toMatchObject({
        base: oldIds['_hash'],
        add: ['ex90'],
        remove: ['cayenne'],
      });
    });
  });

  describe('a master that lacks the predecessor', () => {
    const revisionTo = async (successor: string) => {
      await masterIo.createOrExtendTable({
        tableCfg: revisionsTableCfg('revisions'),
      });
      await masterIo.write({
        data: {
          revisions: {
            _type: 'revisions',
            _data: [
              hip({
                table: 'catalogs',
                predecessor: '',
                successor,
                timestamp: 1,
                id: 'velora',
                version: 1,
              }),
            ],
          },
        } as Rljson,
      });
    };

    it('stops when the predecessor is not there at all', async () => {
      await revisionTo('lost');
      const result = await uploadVersion(catalog2026(), 2);

      expect(result.messages).toEqual([
        'The master lacks the predecessor "lost". ' +
          'Upload the predecessor first.',
      ]);
    });

    it('stops when rows under the predecessor are missing', async () => {
      const before = catalog2025();
      for (const tableCfg of catalogCfgs()) {
        await masterIo.createOrExtendTable({ tableCfg });
      }
      await masterIo.write({
        data: { catalogs: before.rljson['catalogs'] } as Rljson,
      });
      await revisionTo(before.ref);

      const result = await uploadVersion(
        catalog2026(),
        2,
        await secondUploader(),
      );

      expect(result.ok).toBe(false);
      expect(result.messages[0]).toMatch(
        /^The master lacks 1 rows of table ".*" under the predecessor/,
      );
    });
  });

  describe('the answer of the master', () => {
    it('sends the rows the master reports missing, then announces again', async () => {
      const data = catalog2025();
      let first = true;
      const target = targetOf(async (ref, real) => {
        if (!first) return real(ref);
        first = false;
        return {
          r: ref,
          held: false,
          missing: [{ table: 'catalogs', hash: data.ref }],
        };
      });

      const result = await upload(target, data.rljson, {
        table: 'catalogs',
        ref: data.ref,
      });

      expect(result.ok).toBe(true);
      expect(result.rowsSent).toBe(7);
    });

    it('stops when the master keeps reporting rows missing', async () => {
      const data = catalog2025();
      const target = targetOf(async (ref) => ({
        r: ref,
        held: false,
        missing: [],
      }));

      const result = await upload(target, data.rljson, {
        table: 'catalogs',
        ref: data.ref,
      });

      expect(result.messages).toEqual([
        `The master still lacks rows under "${data.ref}" after they were ` +
          'sent. Try again.',
      ]);
    });

    it('stops with the error of the master', async () => {
      const data = catalog2025();
      const target = targetOf(async (ref) => ({
        r: ref,
        held: false,
        error: 'archive down',
      }));

      const result = await upload(target, data.rljson, {
        table: 'catalogs',
        ref: data.ref,
      });

      expect(result.failure).toBe('master');
      expect(result.messages).toEqual([
        `The master did not take "${data.ref}": archive down`,
      ]);
    });

    it('refuses another definition than that of the master', async () => {
      const data = catalog2025();
      await masterIo.createOrExtendTable({
        tableCfg: { ...catalogCfgs()[1]!, isHead: true, _hash: undefined },
      });

      const result = await uploader.upload(data.rljson, {
        table: 'catalogs',
        ref: data.ref,
      });

      expect(result.ok).toBe(false);
      expect(result.failure).toBe('data');
      expect(result.messages).toEqual([
        'The table "prices" has a different definition on the master. ' +
          'Use the definition of the master.',
      ]);

      // The refused definition did not reach the local store
      const local = targetOf((ref, real) => real(ref)).local;
      expect(await local.tableExists('prices')).toBe(false);
    });

    it('turns other errors into a message', async () => {
      const data = catalog2025();
      const target: UploadTarget = {
        ...targetOf((ref, real) => real(ref)),
        announce: () => Promise.reject('gone'),
      };

      const result = await upload(target, data.rljson, {
        table: 'catalogs',
        ref: data.ref,
      });

      expect(result.messages).toEqual(['gone']);
      expect(result.failure).toBe('master');
    });

    it('says so when an error carries nothing', async () => {
      const data = catalog2025();
      const target: UploadTarget = {
        ...targetOf((ref, real) => real(ref)),
        announce: () => Promise.reject(undefined),
      };

      const result = await upload(target, data.rljson, {
        table: 'catalogs',
        ref: data.ref,
      });

      expect(result.messages).toEqual(['undefined']);
    });
  });
});

// .............................................................................
describe('revisionsTableCfg', () => {
  it('has a version column', () => {
    const cfg = revisionsTableCfg('catalogRevisions');
    expect(cfg.key).toBe('catalogRevisions');
    expect(cfg.columns.map((column) => column.key)).toContain('version');
  });
});

// .............................................................................
describe('uploadLimits of the example', () => {
  it('are the defaults of the master', () => {
    expect(uploader.limits).toEqual(uploadLimits());
  });
});

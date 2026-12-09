// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { BsMem } from '@rljson/bs';
import { createSocketPair, Io, IoMem } from '@rljson/io';
import { IoSqliteNode } from '@rljson/io-sqlite-node';
import { Rljson, Route } from '@rljson/rljson';
import {
  Client,
  Server,
  SocketIoBridge,
  UploadLimits,
  uploadLimits,
  UploadOptions as ServerUploadOptions,
} from '@rljson/server';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { io as connectSocket } from 'socket.io-client';

import { upload, UploadOptions, UploadResult } from './upload.ts';

// .............................................................................
/** What an uploader needs. */
export interface UploaderOptions {
  /**
   * A client of the master, created with a route and initialized. Its
   * peer stores reach the master's hub.
   */
  client: Client;

  /** The local store of the client. */
  local: Io;

  /** The limits of the master. Default: the defaults of the master. */
  limits?: ServerUploadOptions;
}

// .............................................................................
/** Where {@link Uploader.connect} finds the master. */
export interface ConnectOptions {
  /** The URL of the master, e.g. "https://master.example.com". */
  master: string;

  /** The flat route of the master's hub, e.g. "cars". */
  route: string;

  /** The socket.io path of the master. Default "/socket.io". */
  path?: string;

  /**
   * The folder of the local SQLite store, created when missing. It keeps
   * the predecessors read down for the next upload. Default: a store in
   * memory.
   */
  dataDir?: string;

  /** The limits of the master. Default: the defaults of the master. */
  limits?: ServerUploadOptions;

  /** How long to wait for the master, in milliseconds. Default 10000. */
  timeoutMs?: number;
}

/** The file of the local store in the data folder. */
export const localStoreFile = 'uploader.sqlite';

// #############################################################################
/**
 * Uploads Rljson data to a master, as a difference against the data the
 * master holds already.
 */
export class Uploader {
  private readonly _limits: UploadLimits;
  private _close: () => Promise<void>;

  // ...........................................................................
  /**
   * Creates an uploader on a connected client.
   * @param _options - The client, its local store and the limits.
   */
  constructor(private readonly _options: UploaderOptions) {
    this._limits = uploadLimits(_options.limits);
    this._close = () => _options.client.tearDown();
  }

  // ...........................................................................
  /**
   * Connects to a master by URL, with a local store of its own.
   * @param options - The master, its route and the local store.
   * @returns The connected uploader. Close it with {@link Uploader.close}.
   */
  static async connect(options: ConnectOptions): Promise<Uploader> {
    const { master, dataDir, timeoutMs = 10000 } = options;
    const route = Route.fromFlat(options.route);

    const local = dataDir === undefined ? await _openIo() : new IoSqliteNode();
    if (local instanceof IoSqliteNode) {
      mkdirSync(dataDir!, { recursive: true });
      local.dbFileName = resolve(dataDir!, localStoreFile);
      await local.init();
      await local.isReady();
    }

    const socket = connectSocket(master, {
      path: options.path ?? '/socket.io',
      transports: ['websocket'],
      reconnection: false,
      timeout: timeoutMs,
      forceNew: true,
    });
    const closeAll = async () => {
      socket.disconnect();
      await local.close();
    };

    try {
      await new Promise<void>((done, fail) => {
        socket.once('connect', () => done());
        socket.once('connect_error', (error) => fail(error));
      });
    } catch (error) {
      await closeAll();
      throw new Error(
        `The master at ${master} cannot be reached: ${(error as Error).message}`,
        { cause: error },
      );
    }

    const client = new Client(
      new SocketIoBridge(socket),
      local,
      new BsMem(),
      route,
    );
    await client.init();

    const uploader = new Uploader({ client, local, limits: options.limits });
    uploader._close = async () => {
      await client.tearDown();
      await closeAll();
    };
    return uploader;
  }

  // ...........................................................................
  /** Disconnects from the master and closes what the uploader opened. */
  close(): Promise<void> {
    return this._close();
  }

  // ...........................................................................
  /**
   * Builds an uploader for tests and docs, with a master in memory that
   * accepts uploads.
   * @param options - The values to change.
   * @returns The uploader and the master it uploads to.
   */
  static async example(
    options: { limits?: ServerUploadOptions; route?: Route } = {},
  ): Promise<{ uploader: Uploader; master: Server; masterIo: Io }> {
    const route = options.route ?? Route.fromFlat('catalogs');
    const masterIo = await _openIo();
    const master = new Server(route, masterIo, new BsMem(), {
      upload: options.limits ?? {},
    });
    await master.init();

    const [masterSide, clientSide] = createSocketPair();
    masterSide.connect();
    await master.addSocket(masterSide);

    const local = await _openIo();
    const client = new Client(clientSide, local, new BsMem(), route);
    await client.init();

    const uploader = new Uploader({ client, local, limits: options.limits });
    return { uploader, master, masterIo };
  }

  // ...........................................................................
  /**
   * Uploads a row and everything under it. Never throws for invalid data:
   * the problems are in the messages of the result.
   * @param rljson - The data, with its table definitions.
   * @param options - What to upload: the table and ref of the row, its
   *   version and the id its revisions name.
   * @returns What the upload did.
   */
  upload(rljson: Rljson, options: UploadOptions): Promise<UploadResult> {
    const { client, local } = this._options;
    return upload(
      {
        hub: client.peerStores.io!,
        local,
        announce: (ref) => client.announce(ref),
        limits: this._limits,
      },
      rljson,
      options,
    );
  }

  // ...........................................................................
  /** The client of the master. */
  get client(): Client {
    return this._options.client;
  }

  // ...........................................................................
  /** The limits of the master. */
  get limits(): UploadLimits {
    return this._limits;
  }
}

// .............................................................................
const _openIo = async (): Promise<IoMem> => {
  const io = new IoMem();
  await io.init();
  await io.isReady();
  return io;
};

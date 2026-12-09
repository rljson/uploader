// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { BsMem } from '@rljson/bs';
import { createSocketPair, Io, IoMem } from '@rljson/io';
import { Rljson, Route } from '@rljson/rljson';
import {
  Client,
  Server,
  UploadLimits,
  uploadLimits,
  UploadOptions as ServerUploadOptions,
} from '@rljson/server';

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

// #############################################################################
/**
 * Uploads Rljson data to a master, as a difference against the data the
 * master holds already.
 */
export class Uploader {
  private readonly _limits: UploadLimits;

  // ...........................................................................
  /**
   * Creates an uploader on a connected client.
   * @param _options - The client, its local store and the limits.
   */
  constructor(private readonly _options: UploaderOptions) {
    this._limits = uploadLimits(_options.limits);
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

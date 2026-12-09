// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { BsMem } from '@rljson/bs';
import { Io, IoMem } from '@rljson/io';
import { Route } from '@rljson/rljson';
import { Server, SocketIoBridge } from '@rljson/server';
import { createServer, Server as HttpServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { Server as SocketIoServer } from 'socket.io';

/** A master that accepts uploads over socket.io on a free port. */
export interface Master {
  /** The URL of the master. */
  url: string;

  /** The store of the master. */
  io: Io;

  /** Stops the master. */
  stop: () => Promise<void>;
}

/**
 * Starts a master over socket.io on a free port.
 * @param route - The flat route of its hub.
 * @param path - The socket.io path.
 * @returns The master.
 */
export const startMaster = async (
  route = 'catalogs',
  path = '/socket.io',
): Promise<Master> => {
  const io = new IoMem();
  await io.init();
  await io.isReady();
  const server = new Server(Route.fromFlat(route), io, new BsMem(), {
    upload: {},
  });
  await server.init();

  const http: HttpServer = createServer();
  const sockets = new SocketIoServer(http, { path });
  sockets.on('connection', (socket) => {
    void server.addSocket(new SocketIoBridge(socket));
  });
  await new Promise<void>((done) => http.listen(0, done));
  const { port } = http.address() as AddressInfo;

  return {
    url: `http://localhost:${port}`,
    io,
    stop: async () => {
      sockets.disconnectSockets(true);
      await new Promise((done) => sockets.close(done));
      await server.tearDown();
    },
  };
};

/**
 * A URL no master listens at.
 * @returns The URL.
 */
export const deadUrl = async (): Promise<string> => {
  const http = createServer();
  await new Promise<void>((done) => http.listen(0, done));
  const { port } = http.address() as AddressInfo;
  await new Promise((done) => http.close(done));
  return `http://localhost:${port}`;
};

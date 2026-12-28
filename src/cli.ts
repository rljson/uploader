// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { Json } from '@rljson/json';
import { Rljson } from '@rljson/rljson';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import { UploadResult } from './upload.ts';
import { ConnectOptions, Uploader } from './uploader.ts';

// .............................................................................
/** The exit codes of the command line. */
export const exitCodes = {
  /** The master holds the upload, or the check passed. */
  ok: 0,
  /** The data, the file or the options are not valid. */
  data: 1,
  /** The master refused the upload or could not be reached. */
  master: 2,
} as const;

// .............................................................................
/** What the command line talks to; tests replace it. */
export interface CliEnv {
  /** Prints a line. */
  log: (line: string) => void;

  /** Reads a file as text. */
  readFile: (path: string) => Promise<string>;

  /** Connects an uploader to a master. */
  connect: (options: ConnectOptions) => Promise<Uploader>;
}

/** The command line as a program runs it. */
export const defaultCliEnv: CliEnv = {
  log: (line) => console.log(line),
  readFile: (path) => readFile(path, 'utf8'),
  connect: (options) => Uploader.connect(options),
};

// .............................................................................
/** The help of the command line. */
export const usage = `Usage: rljson-upload <file.json> --master <url> --route <route> [options]

Uploads Rljson data to a master as a difference against its predecessor.

Options:
  --master <url>      The URL of the master
  --route <route>     The flat route of the master's hub, e.g. cars
  --path <path>       The socket.io path of the master (default /socket.io)
  --table <table>     The table of the uploaded row (default catalogs)
  --ref <hash>        The uploaded row (default: the only row of the table)
  --id <id>           The id the revisions name, needed with --version
  --version <n>       The version; the predecessor is the next lower one
  --previous <hash>   The predecessor on the master; no revisions needed
  --data-dir <dir>    The folder of the local store (default ./uploader-cache)
  --check             Validate and plan only, send nothing
  --help              Print this help

Exit codes: 0 done, 1 the data is not valid, 2 the master refused or could
not be reached.`;

// .............................................................................
/** Stops the command line with a message and an exit code. */
class CliStop extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

// .............................................................................
/**
 * Runs the command line.
 * @param args - The arguments, without the program.
 * @param env - What the command line talks to.
 * @returns The exit code, one of {@link exitCodes}.
 */
export const runCli = async (
  args: string[],
  env: CliEnv = defaultCliEnv,
): Promise<number> => {
  try {
    return await _run(args, env);
  } catch (error) {
    env.log((error as Error).message);
    return error instanceof CliStop ? error.code : exitCodes.data;
  }
};

// .............................................................................
const _run = async (args: string[], env: CliEnv): Promise<number> => {
  const parsed = _parse(args);
  if (parsed.values.help) {
    env.log(usage);
    return exitCodes.ok;
  }

  const { values, positionals } = parsed;
  const [file] = positionals;
  if (positionals.length !== 1 || !values.master || !values.route) {
    throw new CliStop(
      'Name one file, --master and --route.\n\n' + usage,
      exitCodes.data,
    );
  }

  const rljson = await _readRljson(env, file!);
  const table = values.table!;
  const ref = values.ref ?? _onlyRef(rljson, table);
  const version =
    values.version === undefined
      ? undefined
      : Number(values.version.trim() || NaN);

  let uploader: Uploader;
  try {
    uploader = await env.connect({
      master: values.master,
      route: values.route,
      path: values.path,
      dataDir: values['data-dir'],
    });
  } catch (error) {
    throw new CliStop((error as Error).message, exitCodes.master);
  }

  try {
    const result = await uploader.upload(rljson, {
      table,
      ref,
      id: values.id,
      version,
      previous: values.previous,
      check: values.check,
    });
    _report(env, result, values.check!);
    return result.ok ? exitCodes.ok : exitCodes[result.failure!];
  } finally {
    await uploader.close();
  }
};

// .............................................................................
const _parse = (args: string[]) => {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        master: { type: 'string' },
        route: { type: 'string' },
        path: { type: 'string' },
        table: { type: 'string', default: 'catalogs' },
        ref: { type: 'string' },
        id: { type: 'string' },
        version: { type: 'string' },
        previous: { type: 'string' },
        'data-dir': { type: 'string', default: './uploader-cache' },
        check: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
    });
  } catch (error) {
    throw new CliStop(
      `${(error as Error).message}\n\n${usage}`,
      exitCodes.data,
    );
  }
};

// .............................................................................
const _readRljson = async (env: CliEnv, file: string): Promise<Rljson> => {
  let text: string;
  try {
    text = await env.readFile(file);
  } catch (error) {
    throw new CliStop(
      `The file ${file} cannot be read: ${(error as Error).message}`,
      exitCodes.data,
    );
  }
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch (error) {
    throw new CliStop(
      `The file ${file} is not JSON: ${(error as Error).message}`,
      exitCodes.data,
    );
  }
  if (content === null || typeof content !== 'object') {
    throw new CliStop(
      `The file ${file} holds no Rljson. Name a file with tables.`,
      exitCodes.data,
    );
  }
  return content as Rljson;
};

// .............................................................................
const _onlyRef = (rljson: Rljson, table: string): string => {
  const rows = (rljson[table] as { _data?: Json[] } | undefined)?._data ?? [];
  if (rows.length !== 1) {
    throw new CliStop(
      `The table "${table}" of the data has ${rows.length} rows. ` +
        'Name the row to upload with --ref.',
      exitCodes.data,
    );
  }
  return rows[0]?.['_hash'] as string;
};

// .............................................................................
const _report = (env: CliEnv, result: UploadResult, check: boolean) => {
  for (const message of result.messages) env.log(message);
  if (!result.ok) return;
  if (check) {
    env.log(
      `Would send ${result.rowsPlanned} rows, ${result.bytesPlanned} bytes.`,
    );
    return;
  }
  env.log(
    `Sent ${result.rowsSent} rows, ${result.bytesSent} bytes. ` +
      `The master holds "${result.ref}".`,
  );
};

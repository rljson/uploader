<!--
@license
Copyright (c) rljson

Use of this source code is governed by terms that can be
found in the LICENSE file in the root of this package.
-->

# @rljson/uploader

[![npm](https://img.shields.io/npm/v/@rljson/uploader.svg)](https://www.npmjs.com/package/@rljson/uploader)

Uploads Rljson data to a master as a difference against its predecessor.

## Motivation

- A new version of large data, e.g. the next model year of a catalog,
  mostly repeats the version before
- Sending it whole costs time and storage; asking the master row by row
  what it has costs round trips
- The uploader reads the predecessor from the master once, works out the
  difference locally and sends only the rows the master lacks

See it at work with the [demo](demo/README.md): three model years of a
catalog of 1000 cars, uploaded with one command.

## Installation

```bash
pnpm add @rljson/uploader
```

## Usage

### Command line

```bash
rljson-upload catalog-2026.json --master https://master.example.com \
  --route cars --table catalogs --id velora --version 2
```

It prints the messages and what travelled, e.g.

```text
Sent 34 rows, 4411 bytes. The master holds "TLWe755GUHhOBfAu4AB_iA".
```

and exits with `0` when the master holds the upload, `1` when the data,
the file or the options are not valid, and `2` when the master refused the
upload or could not be reached. `--check` validates and plans only:
`Would send 34 rows, 4411 bytes.` `--help` lists every option; without
`--ref` the only row of `--table` is uploaded.

`--previous <hash>` names the predecessor on the master directly, for data
without revisions; with `--version` the revision written names it as its
predecessor.

The predecessors read down are kept in a SQLite store in `--data-dir`,
`./uploader-cache` by default, so the next upload reads only what is new.
Every master has a file of its own there.

An upload that was interrupted is continued by running the same command
again. A version the master has already with the same data sends nothing and
exits with `0`; with other data it is refused.

The program comes with the npm package (`npx rljson-upload`), or as a
single executable built with `node scripts/build-exe.js` into
`exe/rljson-upload`, for the platform it is built on. The workflow
`Build exe` builds it on Linux, Windows and macOS for every push to `main`
and on demand; the executables are the artifacts of the run.

### Library

```ts
import { Uploader } from '@rljson/uploader';

const uploader = await Uploader.connect({
  master: 'https://master.example.com',
  route: 'cars', // the route of the master's hub
  path: '/socket.io', // the socket.io path of the master
  dataDir: './uploader-cache', // the local SQLite store; memory without
});

const result = await uploader.upload(catalog, {
  table: 'catalogs', // the table of the uploaded row
  ref: catalogRef, // the row: a cake, a layer or any component
  id: 'velora', // the id the revisions name
  version: 2, // writes the revision; the predecessor is version 1
  previous: undefined, // or the ref of the predecessor; no revisions needed
  check: false, // true: validate and plan only
});
await uploader.close();

result.ok; // true once the master holds everything and relayed the ref
result.failure; // 'data' or 'master' when not ok
result.messages; // one plain sentence per problem
result.rowsSent; // what travelled; rowsPlanned: what the plan held
```

The master is a `Server` of `@rljson/server` with the option `upload`.
`new Uploader({ client, local })` runs on a `Client` of it that is
connected already; `Uploader.example()` builds one with a master in
memory, for tests.

## How it works

1. **Check:** links every table of the data to its definition in
   `tableCfgs` by key, validates the data with `@rljson/validate`, refuses
   components rows with a missing field and values with control characters
   or broken Unicode, and turns every error into a sentence; checks the
   options, the size of every row, and that the master has no other
   definition of a table
2. **Import** the data into the local store
3. **Find the predecessor:** the option `previous`, or else the revision of
   the master with the next lower `version` for the same table and id; a
   version the master has is continued when the data is the same, and
   refused otherwise
4. **Read it down:** every row under the predecessor the local store lacks
   is read from the master by hash (`MissingRows` of `@rljson/db`)
5. **Derive** the data against the predecessor (`deriveComponent`): layers
   and slice ids become `{ base, add, remove }`; unchanged parts keep their
   hashes
6. **Plan:** the rows under the derived row minus the rows under the
   predecessor (`rowsBetween`), plus the revision row with the version
7. **Send:** creates the tables on the master, writes the rows in batches
   below its limits, announces the ref and sends what the master still
   reports missing, until it answers `held`

See [README.architecture.md](README.architecture.md).

## Limitations

- The executable is built for the platform it is built on; macOS signs it
  for the building machine only
- Validates the uploaded data on its own: references into the predecessor
  must already resolve in the data
- Every column of a components table needs a value: a table definition
  cannot mark a column as optional. Table and column names must be
  lowerCamelCase
- A table keeps the definition the master has; the upload does not add columns
- The first version gets a revision with an empty `predecessor`
- A layer row must fit below the master's `maxRowBytes`; large layers are
  not split

## Status

Before 1.0 — the API may change between minor versions.

## Contributing

See [doc/en/guides/develop-guide.md](doc/en/guides/develop-guide.md).

## License

MIT — see [LICENSE](LICENSE).

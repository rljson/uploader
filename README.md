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

## Installation

```bash
pnpm add @rljson/uploader
```

## Usage

The master is a `Server` of `@rljson/server` with the option `upload`;
the uploader runs on a `Client` of it, created with a route:

```ts
import { Uploader } from "@rljson/uploader";

const uploader = new Uploader({ client, local }); // local: the client's Io
const result = await uploader.upload(catalog, {
  table: "catalogs", // the table of the uploaded row
  ref: catalogRef, // the row: a cake, a layer or any component
  id: "velora", // the id the revisions name
  version: 2, // writes the revision; the predecessor is version 1
});

result.ok; // true once the master holds everything and relayed the ref
result.messages; // one plain sentence per problem
result.rowsSent; // what travelled
```

`Uploader.example()` builds an uploader with a master in memory, for tests.

## How it works

1. **Check:** validates the data with `@rljson/validate` and turns every
   error into a sentence; checks the options and the size of every row
2. **Import** the data into the local store
3. **Find the predecessor:** the revision of the master with the next
   lower `version` for the same table and id; a version the master has is
   refused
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

- Connects through a `Client` given to it; opening the connection to a
  master by URL and a local SQLite store come with the command line tool
- Validates the uploaded data on its own: references into the predecessor
  must already resolve in the data
- The first version gets a revision with an empty `predecessor`
- A layer row must fit below the master's `maxRowBytes`; large layers are
  not split

## Status

Before 1.0 — the API may change between minor versions.

## Contributing

See [doc/en/guides/develop-guide.md](doc/en/guides/develop-guide.md).

## License

MIT — see [LICENSE](LICENSE).

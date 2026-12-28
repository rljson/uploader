<!--
@license
Copyright (c) rljson

Use of this source code is governed by terms that can be
found in the LICENSE file in the root of this package.
-->

# Architecture

## Files

| File                   | Holds                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/uploader.ts`      | `Uploader`: an upload on a connected `Client`; `connect()` by URL with a SQLite store in a data folder; `example()` with a master in memory      |
| `src/cli.ts`           | `runCli(args, env)`: the command line, its options, exit codes and report; `CliEnv` lets tests replace files, output and the connection          |
| `src/bin.ts`           | The program `rljson-upload` (field `bin`): `runCli` on the arguments of the process                                                              |
| `scripts/build-exe.js` | Bundles `src/bin.ts` into one CommonJS file and builds a Node single executable from it, `exe/rljson-upload`                                     |
| `src/upload.ts`        | `upload(target, rljson, options)`: the steps of one upload against an `UploadTarget` (`hub`, `local`, `announce`, `limits`); `revisionsTableCfg` |
| `src/batches.ts`       | `tableRows`, `oversizedRows`, `cutBatches`: rows with their tables, the size check and the batches below the limits                              |
| `src/data-check.ts`    | `dataErrors`: fields missing in components rows and characters not allowed, the checks the validator leaves open                                 |
| `src/messages.ts`      | `validationMessages`: the errors of `@rljson/validate` and `dataErrors` as plain sentences, checked by goldens                                   |

## The target

`upload` works against an `UploadTarget`, not against a socket:

- `hub`: the master's stores through its hub, `client.peerStores.io`.
  Reads by hash, by a where query and of table definitions; writes and
  `createOrExtendTable` pass the upload guard of the master
- `local`: the local store, the client's own Io. It holds the data, the
  predecessor read down and the derived rows
- `announce`: `client.announce(ref)`, answered `held`, `missing` or `error`
- `limits`: the limits of the master, `uploadLimits` of `@rljson/server`

Tests replace `announce` to play the master's answers.

## Errors

`upload` never throws. A step stops with `UploadStop` and a sentence for
the user; every other error, also one that crossed a socket as a plain
object, becomes its message. The result says `ok: false` and keeps the
rows and bytes sent so far.

## Decisions

- The predecessor is the revision with the next lower `version`, not the
  newest revision (`req-upload-old`)
- Every table is linked to its definition by key before validating, so the
  rows are checked against the columns even when the data does not name
  the definitions. The linked copy drops the hashes of the data and of the
  linked tables, which no longer match; the hashes of the rows are checked
- A components row must give every column a value: Rljson has no required
  flag, and a catalog with gaps is refused rather than guessed at. Layers,
  cakes and the other built-in types keep their optional columns
- Characters not allowed are control characters other than tab, line feed
  and carriage return, and broken Unicode; keys starting with `_` are not
  refused here
- `previous` names the predecessor directly and wins over the revisions:
  Rljson data need not have revisions. The revision
  written names `previous` as its predecessor
- A version the master has is derived against the predecessor of its revision.
  The same ref continues that upload: it is announced again, and only what the
  master reports missing is sent. Another ref is refused
- The data equal to its predecessor writes no revision; it is announced too,
  because the local store can know a predecessor the master lacks
- The announcements end when the master holds everything or reports only rows
  it was sent already
- A definition that differs from that of the master is refused before the data
  reaches the local store, which could not take it back
- Every master has its own file in the data folder: a connected client serves
  its local store to the master
- The revision row is sent with the last batch, before the announcement,
  so a relayed ref always has its revision on the master
- Reading the predecessor down stops only when nothing is missing or the
  master lacks a row: every round adds rows, so it ends
- The revision row is sent, but never kept in the local store: a read
  through the master reaches its connected clients too, so a revision kept
  locally would look like one the master has, and a check or a failed
  upload would block the next upload of the same version. Revisions that come
  with the data are told apart from those of the master by their hash
- `check` runs every step up to the plan, reading from the master, and
  sends nothing; `rowsPlanned` and `bytesPlanned` are what the upload would
  send
- Failures are `data` (validation, options, row sizes) or `master`
  (refused, unreachable, any other error); the command line exits `1` or
  `2` for them
- The executable is a Node single executable (SEA): the local store uses
  `node:sqlite`, so there is no native module to ship

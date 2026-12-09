<!--
@license
Copyright (c) rljson

Use of this source code is governed by terms that can be
found in the LICENSE file in the root of this package.
-->

# Architecture

## Files

| File              | Holds                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/uploader.ts` | `Uploader`: an upload on a connected `Client`, and `example()` with a master in memory                                                           |
| `src/upload.ts`   | `upload(target, rljson, options)`: the steps of one upload against an `UploadTarget` (`hub`, `local`, `announce`, `limits`); `revisionsTableCfg` |
| `src/batches.ts`  | `tableRows`, `oversizedRows`, `cutBatches`: rows with their tables, the size check and the batches below the limits                              |
| `src/messages.ts` | `validationMessages`: the errors of `@rljson/validate` as plain sentences                                                                        |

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
- The data equal to its predecessor sends nothing and writes no revision
- The revision row is sent with the last batch, before the announcement,
  so a relayed ref always has its revision on the master
- Reading the predecessor down stops only when nothing is missing or the
  master lacks a row: every round adds rows, so it ends

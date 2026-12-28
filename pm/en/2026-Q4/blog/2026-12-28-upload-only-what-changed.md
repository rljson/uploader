<!--
@license
Copyright (c) rljson

Use of this source code is governed by terms that can be
found in the LICENSE file in the root of this package.
-->

# Upload only what changed

## Motivation

- A new version of a catalog mostly repeats the version before. Sending it
  whole costs time and storage.
- Asking the master for every row whether it is there costs a round trip per
  question.
- The package uploads any Rljson data as a difference to the version before,
  as a library and as the command `rljson-upload`.

## Strategy

- Read the predecessor from the master once and keep it in a local store.
- Work out the difference locally, not on the master.
- Check the data before anything is sent, and explain problems in plain
  sentences.
- Send small batches and announce the row at the end, so an upload can be
  interrupted and continued.
- Know nothing about cars: work with components, layers, cakes and slice ids.

```mermaid
flowchart LR
  F[file] --> V[check]
  V --> I[local store]
  M[(master)] -->|predecessor| I
  I --> D[derive]
  D --> P[plan]
  P -->|only new rows| M
```

## Check

- Missing or additional fields, a missing id, links that lead nowhere and
  control characters are refused, with one sentence per problem.
- An empty `remove` and derived rows that change nothing are refused too, as
  they would store the same content twice.
- The messages are held by golden tests.

## Find the predecessor

- With `--id` and `--version`, it is the next lower version on the master.
- With `--previous <hash>`, it is named directly. The master then needs no
  revisions.

## Send

- `deriveComponent` of `@rljson/db` writes the new version against the
  predecessor, and `rowsBetween` lists the rows that are new.
- The rows go to the master in batches below its limits. The announcement is
  repeated with what is still missing until the master answers `held`.
- An interrupted upload is continued by running the same command again. A
  version that is there already with the same data sends nothing.
- `--check` stops before this step and prints what would be sent.

## One file to run

- `scripts/build-exe.js` builds the command as a single executable, so nobody
  has to install Node. A workflow builds it for Linux, Windows and macOS.

## Demo

- `demo/run.ts` generates a catalog with three model years and uploads each
  of them. The numbers are the same on every run:

| Model year | Rows in the file | Rows sent | Bytes sent |
| ---------- | ---------------- | --------- | ---------- |
| 2030       | 109              | 110       | 127782     |
| 2031       | 229              | 122       | 58778      |
| 2032       | 429              | 202       | 73485      |

## Result

- A later version sends about a third of the bytes of its file.
- Catalogs of a data generator and data of a converter upload without any
  change to the program.

## Open Points

- The program does not sign in at the master yet.
- A layer that covers only some of the slice ids of its cake is refused.
- The executable for macOS is signed for the machine that built it only.

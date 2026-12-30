# Changelog

## [Unreleased]

### Demo

- `demo/run.ts` generates a catalog with several model years, uploads each
  to a master in memory or to a running one, and lists the versions there;
  see `demo/README.md`.

### Messages for the one form of `add` and `remove`

- A file with an empty `remove`, or with a derived row that adds and removes
  nothing, is refused before anything is sent, with a plain sentence.

### Upload Rljson data as a difference

- **`Uploader`** uploads a row and everything under it to a master on a
  connected `Client` of `@rljson/server`: it validates the data, reads the
  predecessor down, derives the data against it, sends only the rows the
  master lacks in bounded batches and announces the ref until the master
  answers `held`.
- With a `version` and an `id`, the predecessor is the revision with the
  next lower version, and a revision row with the version is written. Its
  table takes `createRevisionsTableCfg()` of `@rljson/rljson`.
- With `previous`, or `--previous` on the command line, the upload is
  derived against the row it names; no revisions are needed. With a
  version, the revision written names that row as its predecessor.
- The same upload can be run again: it continues after an interruption, and
  sends nothing when the master holds the version with the same data.
- **`upload(target, rljson, options)`** runs the same against any
  `UploadTarget`.
- **`Uploader.connect`** opens the connection to a master by URL and a
  local SQLite store in a data folder, one file per master; `close()` ends
  both.
- **`rljson-upload`**, the command line: uploads a JSON file, `--check`
  plans without sending, exit codes `0`, `1` for invalid data and `2` for
  a master that refused or could not be reached. `scripts/build-exe.js`
  builds it as a Node single executable; the workflow `build-exe.yml`
  builds it on Linux, Windows and macOS and keeps each as an artifact.
- Before validating, every table is linked to its definition by key, so
  fields a definition does not know and values of the wrong type are
  refused even when the data does not name its definitions.
- The result says `rowsPlanned`, `bytesPlanned` and, when it failed, its
  `failure`: `data` or `master`.
- **`dataErrors`** checks what the validator leaves open: every row of a
  components table gives each column of its definition a value, and no
  value holds a control character other than tab, line feed and carriage
  return, or broken Unicode. A row of a root or head table without `id` is
  refused by the validator of `@rljson/rljson`.
- **`validationMessages`** turns the errors of `@rljson/validate` and of
  `dataErrors` into plain sentences, checked by goldens in
  `test/goldens/validation`; `cutBatches` and `oversizedRows` keep within the limits
  of the master.

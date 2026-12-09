# Changelog

## [Unreleased]

### Upload Rljson data as a difference

- **`Uploader`** uploads a row and everything under it to a master on a
  connected `Client` of `@rljson/server`: it validates the data, reads the
  predecessor down, derives the data against it, sends only the rows the
  master lacks in bounded batches and announces the ref until the master
  answers `held`.
- With a `version` and an `id`, the predecessor is the revision with the
  next lower version, and a revision row with the version is written.
- **`upload(target, rljson, options)`** runs the same against any
  `UploadTarget`.
- **`validationMessages`** turns the errors of `@rljson/validate` into
  plain sentences; `cutBatches` and `oversizedRows` keep within the limits
  of the master.

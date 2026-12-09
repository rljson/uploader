#!/usr/bin/env node
// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { runCli } from './cli.ts';

// The program rljson-upload: runs the command line on its arguments.
void runCli(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});

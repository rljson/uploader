// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { mkdir, readFile, writeFile } from 'fs/promises';
import { dirname, join, relative } from 'path';
import { expect } from 'vitest';

/** The golden files are written again when UPDATE_GOLDENS is true. */
export const shouldUpdateGoldens = () =>
  process.env['UPDATE_GOLDENS'] === 'true';

/**
 * Compares a text with a golden file in test/goldens.
 * @param fileName - The path of the golden file below test/goldens.
 * @returns An object whose toBe compares the text.
 */
export const expectGolden = (fileName: string) => ({
  toBe: async (text: string) => {
    const filePath = join(__dirname, '..', 'goldens', fileName);

    if (shouldUpdateGoldens()) {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, text);
    }

    const golden = await readFile(filePath, 'utf8').catch(() => undefined);
    if (golden !== text) {
      expect.fail(
        'Run »UPDATE_GOLDENS=true pnpm vitest run« and review ' +
          `"${relative(process.cwd(), filePath)}".`,
      );
    }
  },
});

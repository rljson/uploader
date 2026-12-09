// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { describe, expect, it } from 'vitest';

import { validationMessages } from '../src/messages.ts';

describe('validationMessages', () => {
  it('is empty for valid data', () => {
    expect(validationMessages({ base: { hasErrors: false } })).toEqual([]);
  });

  it('says every error in a plain sentence with its details', () => {
    const messages = validationMessages({
      base: {
        hasErrors: true,
        refsNotFound: { table: 'catalogs', ref: 'abc' },
      },
    });
    expect(messages).toEqual([
      'Some rows point to rows that are not in the data. Add the rows. ' +
        'Details: {"table":"catalogs","ref":"abc"}',
    ]);
  });

  it('turns an error it has no sentence for into words', () => {
    const messages = validationMessages({
      custom: { hasErrors: true, someNewError: true },
    });
    expect(messages).toEqual(['Some new error. Details: true']);
  });

  it('shortens long details', () => {
    const messages = validationMessages({
      base: { hasErrors: true, dataNotFound: 'x'.repeat(1000) },
    });
    expect(messages[0]!.endsWith('…')).toBe(true);
    expect(messages[0]!.length).toBeLessThan(400);
  });
});

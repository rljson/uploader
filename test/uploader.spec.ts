// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { describe, expect, it } from 'vitest';

import { Uploader } from '../src/uploader.ts';

describe('Uploader', () => {
  it('greets with the greeting', () => {
    expect(new Uploader('Hi').greet('Ada')).toBe('Hi, Ada!');
  });

  it('example() greets with Hello', () => {
    expect(Uploader.example().greet('Ada')).toBe('Hello, Ada!');
    expect(Uploader.example({ greeting: 'Hey' }).greeting).toBe('Hey');
  });
});

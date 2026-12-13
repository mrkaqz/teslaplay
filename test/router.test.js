import { afterEach, describe, expect, it } from 'vitest';
import { go } from '../web/src/router.js';

describe('moving between pages', () => {
  const real = globalThis.location;
  afterEach(() => { globalThis.location = real; });

  it('adds a history step normally, and none when moving from one video to the next', () => {
    const replaced = [];
    globalThis.location = { hash: '', replace: (u) => replaced.push(u) };
    go('/watch/AAAAAAAAAAA');
    expect(location.hash).toBe('/watch/AAAAAAAAAAA');
    go('/watch/BBBBBBBBBBB', { replace: true });
    expect(replaced).toEqual(['#/watch/BBBBBBBBBBB']);
    expect(location.hash).toBe('/watch/AAAAAAAAAAA');
  });
});

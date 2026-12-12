import { describe, expect, it } from 'vitest';
import { insertFrameSorted, pickVideoFrame, supportsWebCodecs } from '../web/src/canvasEngine.js';

function fakeFrame(timestamp) {
  let closed = false;
  return {
    timestamp,
    get closed() { return closed; },
    close() { closed = true; },
  };
}

describe('canvasEngine helpers', () => {
  it('detects WebCodecs + Web Audio support', () => {
    expect(supportsWebCodecs({})).toBe(false);
    expect(supportsWebCodecs({ VideoDecoder: () => {}, AudioDecoder: () => {}, AudioContext: () => {} })).toBe(true);
    expect(supportsWebCodecs({ VideoDecoder: () => {}, AudioDecoder: () => {}, webkitAudioContext: () => {} })).toBe(true);
  });

  it('inserts frames in presentation timestamp order', () => {
    const q = [];
    insertFrameSorted(q, fakeFrame(300));
    insertFrameSorted(q, fakeFrame(100));
    insertFrameSorted(q, fakeFrame(200));
    insertFrameSorted(q, fakeFrame(400));
    expect(q.map((f) => f.timestamp)).toEqual([100, 200, 300, 400]);
  });

  it('picks the latest frame <= clockUs and closes skipped older frames', () => {
    const f1 = fakeFrame(10_000);
    const f2 = fakeFrame(40_000);
    const f3 = fakeFrame(80_000);
    const q = [f1, f2, f3];

    expect(pickVideoFrame(q, 5_000)).toBeNull();
    expect(q).toHaveLength(3);

    const picked = pickVideoFrame(q, 50_000);
    expect(picked).toBe(f2);
    expect(f1.closed).toBe(true);
    expect(f2.closed).toBe(false);
    expect(f3.closed).toBe(false);
    expect(q).toEqual([f3]);
  });
});

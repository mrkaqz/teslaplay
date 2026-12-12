import { describe, expect, it } from 'vitest';
import { endedEarly, insertFrameSorted, outputDelaySec, pickVideoFrame, shouldHoldDownload, supportsWebCodecs, wantsDecode } from '../web/src/canvasEngine.js';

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

describe('canvas player buffering', () => {
  it('keeps downloading until audio arrives, however much video is waiting', () => {
    // ffmpeg puts a fragment's video before its audio: holding here would never start playback.
    expect(shouldHoldDownload({ hasAudio: true, audioAheadSec: 0, pendingVideo: 5000 })).toBe(false);
    expect(shouldHoldDownload({ hasAudio: true, audioAheadSec: 4.5, pendingVideo: 0 })).toBe(true);
    expect(shouldHoldDownload({ hasAudio: false, audioAheadSec: 0, pendingVideo: 200 })).toBe(true);
  });

  it('decodes only a few frames ahead', () => {
    expect(wantsDecode(0, 0)).toBe(true);
    expect(wantsDecode(10, 2)).toBe(false);
  });
});

describe('audio output delay', () => {
  it('adds up what the browser reports and ignores nonsense', () => {
    expect(outputDelaySec({ outputLatency: 0.2, baseLatency: 0.05 })).toBeCloseTo(0.25);
    expect(outputDelaySec({})).toBe(0);
    expect(outputDelaySec({ outputLatency: 30 })).toBe(0);
  });
});

describe('early end of stream', () => {
  it('is told apart from the real end', () => {
    expect(endedEarly({ duration: 213, startSec: 0, receivedSec: 30 })).toBe(true);
    expect(endedEarly({ duration: 213, startSec: 100, receivedSec: 112 })).toBe(false);
    expect(endedEarly({ duration: 0, startSec: 0, receivedSec: 30 })).toBe(false);
  });
});

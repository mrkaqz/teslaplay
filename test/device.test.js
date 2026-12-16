import { describe, expect, it } from 'vitest';
import { detectDevice, resolveDevice } from '../web/src/device.js';
import { afterEnd, chooseNext, leavesQueue } from '../web/src/playback.js';

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 14; SM-X900) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  tesla: 'Mozilla/5.0 (X11; GNU/Linux) AppleWebKit/601.1 (KHTML, like Gecko) Tesla QtCarBrowser Safari/601.1',
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
};

describe('detectDevice', () => {
  it('knows phones by their user agent', () => {
    expect(detectDevice({ userAgent: UA.iphone })).toBe('phone');
    expect(detectDevice({ userAgent: UA.android })).toBe('phone');
  });

  it('takes the Tesla browser, a tablet and a laptop for the car', () => {
    expect(detectDevice({ userAgent: UA.tesla, maxTouchPoints: 5, width: 1180, height: 820 })).toBe('car');
    expect(detectDevice({ userAgent: UA.androidTablet, maxTouchPoints: 5, width: 1200, height: 800 })).toBe('car');
    expect(detectDevice({ userAgent: UA.desktop, width: 1920, height: 1080 })).toBe('car');
  });

  it('takes any touch screen with a short side under 600 px for a phone', () => {
    expect(detectDevice({ userAgent: UA.androidTablet, maxTouchPoints: 5, width: 390, height: 844 })).toBe('phone');
    // A small desktop window has no touch screen.
    expect(detectDevice({ userAgent: UA.desktop, maxTouchPoints: 0, width: 500, height: 700 })).toBe('car');
  });

  it('never calls the car browser a phone, whatever its size', () => {
    expect(detectDevice({ userAgent: `${UA.tesla} Mobile`, maxTouchPoints: 5, width: 400, height: 500 })).toBe('car');
  });

  it('lets the driver override what the browser says', () => {
    expect(resolveDevice('phone', 'car')).toBe('phone');
    expect(resolveDevice('car', 'phone')).toBe('car');
    expect(resolveDevice('auto', 'phone')).toBe('phone');
    expect(resolveDevice(null, 'car')).toBe('car');
    expect(resolveDevice('nonsense', 'car')).toBe('car');
  });
});

const v = (id) => ({ id });

describe('chooseNext', () => {
  it('plays the queue first, then the list, then stops', () => {
    expect(chooseNext({ id: 'a', queue: [v('q1'), v('q2')], list: [v('a'), v('b')] })).toEqual({ video: v('q1'), from: 'queue' });
    expect(chooseNext({ id: 'a', queue: [], list: [v('a'), v('b')] })).toEqual({ video: v('b'), from: 'list' });
    expect(chooseNext({ id: 'b', queue: [], list: [v('a'), v('b')] })).toEqual({ video: null, from: null });
    expect(chooseNext({ id: 'x', queue: [], list: [] })).toEqual({ video: null, from: null });
  });

  it('goes on after a clip that is itself still in the queue, as on a phone', () => {
    const queue = [v('q1'), v('q2'), v('q3')];
    expect(chooseNext({ id: 'q2', queue, list: [] }).video).toEqual(v('q3'));
    // The last one in the queue falls back to the list.
    expect(chooseNext({ id: 'q3', queue, list: [v('q3'), v('z')] })).toEqual({ video: v('z'), from: 'list' });
    expect(chooseNext({ id: 'q3', queue, list: [] }).video).toBeNull();
  });
});

describe('afterEnd', () => {
  it('always plays a queued video, but the list only when the driver wants it', () => {
    expect(afterEnd({ video: v('q'), from: 'queue' }, false)).toEqual(v('q'));
    expect(afterEnd({ video: v('l'), from: 'list' }, false)).toBeNull();
    expect(afterEnd({ video: v('l'), from: 'list' }, true)).toEqual(v('l'));
    expect(afterEnd({ video: null, from: null }, true)).toBeNull();
  });
});

describe('leavesQueue', () => {
  it('takes a clip off the queue in the car, never from a phone', () => {
    const queue = [v('a'), v('b')];
    expect(leavesQueue({ id: 'a', queue, phone: false })).toBe(true);
    expect(leavesQueue({ id: 'a', queue, phone: true })).toBe(false);
    expect(leavesQueue({ id: 'zzz', queue, phone: false })).toBe(false);
  });
});

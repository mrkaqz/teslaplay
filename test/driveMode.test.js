import { describe, expect, it } from 'vitest';
import { createDriveMode, watchDriving } from '../web/src/driveMode.js';

const kmh = (v) => v / 3.6;

describe('drive mode', () => {
  it('switches to audio after moving 3 s and back after stopping 5 s', () => {
    const d = createDriveMode();
    expect(d.update(kmh(20), 0)).toBe('video');
    expect(d.update(kmh(20), 2000)).toBe('video');
    expect(d.update(kmh(20), 3000)).toBe('audio');
    expect(d.update(0, 4000)).toBe('audio');
    expect(d.update(0, 8000)).toBe('audio');
    expect(d.update(0, 9000)).toBe('video');
  });
  it('ignores short bursts and in-between speeds', () => {
    const d = createDriveMode();
    d.update(kmh(10), 0);
    d.update(kmh(3), 1000); // between thresholds resets timers
    d.update(kmh(10), 2000);
    expect(d.update(kmh(10), 4000)).toBe('video');
    expect(d.update(kmh(10), 5000)).toBe('audio');
  });
  it('keeps the mode when speed is unknown', () => {
    const d = createDriveMode({ initial: 'audio' });
    expect(d.update(null, 0)).toBe('audio');
    expect(d.update(null, 99999)).toBe('audio');
  });
  it('manual choice wins until the automatic mode changes', () => {
    const d = createDriveMode();
    expect(d.setManual('audio')).toBe('audio');
    d.update(kmh(20), 0);
    d.update(kmh(20), 3000); // auto -> audio, manual cleared
    expect(d.mode).toBe('audio');
    d.setManual('video');
    expect(d.mode).toBe('video');
  });
  it('watchDriving reports GPS status and mode', () => {
    let cb; let errCb;
    const geo = { watchPosition: (ok, err) => { cb = ok; errCb = err; return 7; }, clearWatch: (id) => { geo.cleared = id; } };
    const seen = [];
    const w = watchDriving((m, g) => seen.push([m, g]), geo);
    cb({ coords: { speed: kmh(30) }, timestamp: 0 });
    cb({ coords: { speed: kmh(30) }, timestamp: 3500 });
    errCb();
    w.stop();
    expect(seen).toEqual([['video', 'starting'], ['video', 'ok'], ['audio', 'ok'], ['audio', 'denied']]);
    expect(geo.cleared).toBe(7);
    const none = []; watchDriving((m, g) => none.push(g), undefined);
    expect(none).toEqual(['unavailable']);
  });
});

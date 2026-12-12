// Decides "video" or "audio" from GPS speed.
// Moving above MOVE_KMH for MOVE_MS switches to audio (no picture).
// Stopped (below STOP_KMH) for STOP_MS switches back to video.
export const MOVE_KMH = 5;
export const STOP_KMH = 1;
export const MOVE_MS = 3000;
export const STOP_MS = 5000;

export function createDriveMode({ initial = 'video' } = {}) {
  let mode = initial;
  let movingSince = null;
  let stoppedSince = null;
  let manual = null; // 'audio' | 'video' | null

  return {
    get mode() { return manual || mode; },
    get auto() { return mode; },
    setManual(m) { manual = m; return this.mode; },
    // speedMps: m/s from Geolocation (null = unknown). t: timestamp in ms.
    update(speedMps, t) {
      if (speedMps == null || Number.isNaN(speedMps)) {
        movingSince = null; stoppedSince = null; // unknown: keep current mode
        return this.mode;
      }
      const kmh = speedMps * 3.6;
      if (kmh >= MOVE_KMH) {
        stoppedSince = null;
        movingSince ??= t;
        if (mode === 'video' && t - movingSince >= MOVE_MS) { mode = 'audio'; manual = null; }
      } else if (kmh <= STOP_KMH) {
        movingSince = null;
        stoppedSince ??= t;
        if (mode === 'audio' && t - stoppedSince >= STOP_MS) { mode = 'video'; manual = null; }
      } else {
        movingSince = null; stoppedSince = null;
      }
      return this.mode;
    },
  };
}

// Watches GPS and calls onChange(mode, gpsStatus). gpsStatus: 'starting' | 'ok' | 'denied' | 'unavailable'.
// Returns { stop, setManual }.
export function watchDriving(onChange, geo = globalThis.navigator?.geolocation, clock = () => Date.now()) {
  const dm = createDriveMode();
  let gps = geo ? 'starting' : 'unavailable';
  let last = dm.mode;
  const emit = () => { last = dm.mode; onChange(dm.mode, gps); };
  let id = null;
  if (geo) {
    id = geo.watchPosition(
      (pos) => {
        const first = gps !== 'ok';
        gps = 'ok';
        dm.update(pos.coords.speed, pos.timestamp ?? clock());
        if (first || dm.mode !== last) emit();
      },
      () => { gps = 'denied'; emit(); },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 },
    );
  }
  emit();
  return {
    stop: () => { if (id != null) geo.clearWatch(id); },
    setManual: (m) => { dm.setManual(m); emit(); },
  };
}

import { useEffect, useRef, useState } from 'preact/hooks';
import { createCanvasPlayer } from './canvasEngine.js';
import { note } from './log.js';
import { api } from './api.js';
import { downloadLabel, waitForDownload } from './download.js';

const SYNC_KEY = 'tp:syncMs';
const storedSync = () => Number(localStorage.getItem(SYNC_KEY)) || 0;

const mmss = (t) => {
  const s = Math.max(0, Math.floor(t || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${m}:${String(r).padStart(2, '0')}`;
};

export function CanvasVideoView({ id, duration = 0, start, posRef, bufferSec = 60, onEnded, onFallback }) {
  const stageRef = useRef(null);
  const canvasRef = useRef(null);
  const engineRef = useRef(null);

  const [status, setStatus] = useState('downloading');
  const [progress, setProgress] = useState(null);
  const [time, setTime] = useState(start || 0);
  const [loaded, setLoaded] = useState(0); // seconds into the video loaded so far
  const [scrub, setScrub] = useState(null);
  const [errMsg, setErrMsg] = useState(null);
  const [isFs, setIsFs] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncMs, setSyncMs] = useState(storedSync);
  const syncRef = useRef(syncMs);
  const durationRef = useRef(duration);
  durationRef.current = duration; // video details may arrive after the first render
  // Kept on this device: the delay depends on its speakers or Bluetooth.
  const changeSync = (ms) => {
    const v = Math.max(-2000, Math.min(2000, ms));
    syncRef.current = v;
    setSyncMs(v);
    localStorage.setItem(SYNC_KEY, String(v));
  };

  useEffect(() => {
    const onFs = () => setIsFs(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    setErrMsg(null);
    setStatus('downloading');
    setProgress(null);
    let engine = null;
    let cancelled = false;
    const fail = (e) => {
      note(`canvas player ${id}: ${e?.name || 'Error'}: ${e?.message || e}`);
      setStatus('error');
      setErrMsg(e?.message || 'เล่นวิดีโอผ่าน Canvas ไม่ได้');
    };
    const play = () => {
      setStatus('loading');
      engine = createCanvasPlayer({
        videoId: id,
        canvas: canvasRef.current,
        startAt: posRef.current || start || 0,
        duration: durationRef.current,
        onTime: (t) => {
          posRef.current = t;
          setTime(t);
        },
        onState: (st) => setStatus(st),
        onEnded: () => onEnded?.(),
        onLog: (m) => note(`canvas player ${id}: ${m}`),
        onError: fail,
        getSyncMs: () => syncRef.current,
        bufferSec,
        onBuffer: setLoaded,
      });
      engineRef.current = engine;
    };
    // The server downloads the whole video first; playback starts when it has the file.
    waitForDownload(api, id, { onProgress: setProgress, isCancelled: () => cancelled })
      .then((ready) => { if (ready && !cancelled) play(); }, (e) => { if (!cancelled) fail(e); });
    return () => {
      cancelled = true;
      if (!engine) return;
      const t = engine.currentTime();
      if (typeof t === 'number' && t > 0) posRef.current = t;
      engine.destroy();
      engineRef.current = null;
    };
  }, [id]);

  const togglePlay = () => {
    const eng = engineRef.current;
    if (!eng) return;
    if (status === 'playing') eng.pause();
    else eng.play();
  };

  const seekTo = (sec) => {
    const target = Math.max(0, duration > 0 ? Math.min(duration, sec) : sec);
    posRef.current = target;
    setTime(target);
    engineRef.current?.seek(target);
  };

  const toggleFs = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else stageRef.current?.requestFullscreen?.();
  };

  const shownTime = scrub ?? time;
  const maxDur = duration > 0 ? duration : Math.max(100, Math.ceil(shownTime));
  const playedPct = Math.min(100, (100 * shownTime) / maxDur);
  const loadedPct = Math.max(playedPct, Math.min(100, (100 * loaded) / maxDur));

  return (
    <div class="video video-stage" ref={stageRef}>
      <canvas ref={canvasRef} onClick={togglePlay} />

      {status === 'downloading' && (
        <div class="canvas-overlay">
          <div class="spinner" />
          <div>{downloadLabel(progress)}</div>
          {progress?.state === 'downloading' && (
            <div class="meter download-meter"><div style={{ width: `${progress.percent || 0}%` }} /></div>
          )}
        </div>
      )}

      {status === 'loading' && (
        <div class="canvas-overlay">
          <div class="spinner" />
          <div>กำลังโหลด…</div>
        </div>
      )}

      {status === 'needTap' && (
        <div class="canvas-overlay">
          <button class="btn primary round huge" onClick={() => engineRef.current?.play()}>▶</button>
        </div>
      )}

      {status === 'error' && (
        <div class="canvas-overlay">
          <div class="error">{errMsg}</div>
          {onFallback && <button class="btn primary" onClick={onFallback}>ใช้ตัวเล่น YouTube แทน</button>}
        </div>
      )}

      {syncOpen && (
        <div class="canvas-controls sync-row">
          <span class="small muted">ปรับภาพกับเสียง</span>
          <button class="btn" onClick={() => changeSync(syncMs + 100)}>ภาพมาก่อนเสียง</button>
          <button class="btn" onClick={() => changeSync(syncMs - 100)}>เสียงมาก่อนภาพ</button>
          <span class="time-label">{syncMs > 0 ? '+' : ''}{syncMs} ms</span>
          <button class="btn" onClick={() => changeSync(0)}>รีเซ็ต</button>
        </div>
      )}

      <div class="canvas-controls">
        <button class="btn" onClick={togglePlay}>{status === 'playing' ? '❚❚' : '▶'}</button>
        <button class="btn" onClick={() => seekTo(shownTime - 15)}>−15</button>
        <button class="btn" onClick={() => seekTo(shownTime + 30)}>+30</button>
        <input
          class="scrubber"
          // One bar: played in red, loaded ahead in grey, like YouTube's.
          style={{ '--track': `linear-gradient(to right, var(--accent) ${playedPct}%, var(--loaded) ${playedPct}%, var(--loaded) ${loadedPct}%, var(--panel2) ${loadedPct}%)` }}
          type="range"
          min={0}
          max={maxDur}
          step={1}
          value={Math.min(maxDur, Math.floor(shownTime))}
          onInput={(e) => setScrub(Number(e.currentTarget.value))}
          onChange={(e) => {
            const v = Number(e.currentTarget.value);
            setScrub(null);
            seekTo(v);
          }}
        />
        <span class="small muted time-label">
          {mmss(shownTime)}{duration > 0 ? ` / ${mmss(duration)}` : ''}
        </span>
        <button class="btn" onClick={() => setSyncOpen(!syncOpen)}>ซิงค์</button>
        <button class="btn" onClick={toggleFs}>{isFs ? '✕' : '⛶'}</button>
      </div>
    </div>
  );
}

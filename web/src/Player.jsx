import { useEffect, useRef, useState } from 'preact/hooks';
import { api, getQueue } from './api.js';
import { go } from './router.js';
import { CanvasVideoView } from './CanvasVideoView.jsx';
import { supportsWebCodecs } from './canvasEngine.js';
import { note, reportPlayback } from './log.js';
import { downloadLabel, fetchWhole, waitForDownload } from './download.js';
import { SeekBar, mmss } from './components.jsx';

let ytReady;
function loadYouTubeApi() {
  ytReady ??= new Promise((resolve) => {
    if (window.YT?.Player) return resolve(window.YT);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(s);
  });
  return ytReady;
}

function IFrameVideoView({ id, start, posRef, onEnded }) {
  const host = useRef(null);
  useEffect(() => {
    let player;
    let alive = true;
    let tick;
    loadYouTubeApi().then((YT) => {
      if (!alive) return;
      const el = document.createElement('div');
      host.current.replaceChildren(el);
      player = new YT.Player(el, {
        host: 'https://www.youtube-nocookie.com',
        videoId: id,
        width: '100%',
        height: '100%',
        playerVars: { autoplay: 1, start: Math.floor(start || 0), playsinline: 1, rel: 0 },
        events: {
          onStateChange: (e) => { if (e.data === YT.PlayerState.ENDED) onEnded(); },
        },
      });
      tick = setInterval(() => {
        const t = player?.getCurrentTime?.();
        if (typeof t === 'number' && t > 0) posRef.current = t;
      }, 1000);
    });
    return () => {
      alive = false;
      clearInterval(tick);
      const t = player?.getCurrentTime?.();
      if (typeof t === 'number' && t > 0) posRef.current = t;
      player?.destroy?.();
    };
  }, [id]);
  return <div class="video" ref={host} />;
}

function AudioView({ video, start, posRef, onEnded, onNext }) {
  const el = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [needTap, setNeedTap] = useState(false);
  const [err, setErr] = useState(null);
  const [time, setTime] = useState(start || 0);
  const [src, setSrc] = useState(null);
  const [loading, setLoading] = useState('กำลังเตรียมดาวน์โหลด…');
  const [copy, setCopy] = useState(null); // the copy in this browser: { pct } while loading, { ready: true }, or { failed: true }
  const [length, setLength] = useState(video.duration || 0);
  const [bufEnd, setBufEnd] = useState(0); // how far the browser has read ahead while streaming
  // Where playback really is: a jump to the end that nobody asked for doesn't move it.
  const steady = useRef(start || 0);
  const jumping = useRef(false); // a seek the player or the driver asked for
  const earlyEnds = useRef(0);
  const size = useRef(0);
  const srcRef = useRef(null);
  srcRef.current = src;
  const blobUrl = useRef(null);
  const wantPlay = useRef(true); // what the driver wants: playing, unless they paused
  const direct = `/api/audio/${video.id}`;

  // Moves playback onto the other source at the same moment, playing or paused as it was.
  const switchTo = (url, why) => {
    const a = el.current;
    if (!a || !url || srcRef.current === url) return;
    // Not a jump: while the new source loads the element says 0:00, which must not count.
    jumping.current = false;
    note(`audio player ${video.id}: ${why}, switched to ${url === direct ? 'streaming from the server' : 'the copy in this browser'} at ${mmss(steady.current)}`);
    setSrc(url);
  };

  useEffect(() => {
    const a = el.current;
    if (!a) return undefined; // live stream: there is no player
    steady.current = start || 0;
    earlyEnds.current = 0;
    wantPlay.current = true;
    const onMeta = () => {
      if (Number.isFinite(a.duration) && !video.duration) setLength(a.duration);
      note(`audio player ${video.id}: ready, length ${a.duration.toFixed(0)}s (video ${video.duration || '?'}s), starting at ${steady.current.toFixed(0)}s, `
        + (srcRef.current === direct ? 'streaming from the server' : `from the copy in this browser (${(size.current / 1e6).toFixed(1)} MB)`));
      if (steady.current) { jumping.current = true; a.currentTime = steady.current; }
      if (wantPlay.current) a.play().then(() => setNeedTap(false), () => setNeedTap(true));
    };
    const onTime = () => {
      if (jumping.current || Math.abs(a.currentTime - steady.current) < 5) steady.current = a.currentTime;
      posRef.current = steady.current;
      setTime(steady.current);
    };
    const onSeeked = () => {
      if (jumping.current) steady.current = a.currentTime;
      jumping.current = false;
    };
    // The end of what the browser has read around the current time.
    const onProgress = () => {
      for (let i = 0; i < a.buffered.length; i++) {
        if (a.buffered.start(i) <= a.currentTime + 1 && a.buffered.end(i) >= a.currentTime) setBufEnd(a.buffered.end(i));
      }
    };
    a.addEventListener('loadedmetadata', onMeta);
    a.addEventListener('timeupdate', onTime);
    a.addEventListener('seeked', onSeeked);
    a.addEventListener('progress', onProgress);
    a.addEventListener('timeupdate', onProgress);

    let cancelled = false;
    const abort = new AbortController();
    // Plays from the server as soon as it has the file, and meanwhile loads the whole file into
    // this browser, so a weak signal can't stop the sound once it is here.
    (async () => {
      const ready = await waitForDownload(api, video.id, {
        kind: 'audio', isCancelled: () => cancelled, onProgress: (job) => setLoading(downloadLabel(job)),
      });
      if (!ready || cancelled) return;
      setLoading(null);
      setSrc(direct);
      const t0 = performance.now();
      setCopy({ pct: 0 });
      try {
        const blob = await fetchWhole(direct, { signal: abort.signal, onProgress: (pct) => setCopy({ pct }) });
        if (cancelled) return;
        if (!blob) { setCopy({ failed: true }); note(`audio player ${video.id}: too big to keep in this browser, streaming it`); return; }
        blobUrl.current = URL.createObjectURL(blob);
        size.current = blob.size;
        setCopy({ ready: true });
        note(`audio player ${video.id}: whole file in this browser (${(blob.size / 1e6).toFixed(1)} MB in ${((performance.now() - t0) / 1000).toFixed(0)}s)`);
        switchTo(blobUrl.current, 'copy loaded');
      } catch (e) {
        if (cancelled) return;
        setCopy({ failed: true });
        note(`audio player ${video.id}: could not load the whole file (${e.message}), streaming it`);
      }
    })().catch((e) => {
      if (cancelled) return;
      note(`audio player ${video.id}: ${e.message}`);
      setLoading(null);
      setErr(e.message);
    });

    return () => {
      cancelled = true;
      abort.abort();
      a.removeEventListener('loadedmetadata', onMeta);
      a.removeEventListener('timeupdate', onTime);
      a.removeEventListener('seeked', onSeeked);
      a.removeEventListener('progress', onProgress);
      a.removeEventListener('timeupdate', onProgress);
      if (steady.current > 0) posRef.current = steady.current;
      a.pause();
      a.removeAttribute('src');
      a.load();
      if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
      blobUrl.current = null;
    };
  }, [video?.id]);

  const toggle = () => {
    const a = el.current;
    if (!src) return;
    wantPlay.current = a.paused;
    if (a.paused) a.play().then(() => setNeedTap(false), () => setNeedTap(true)); else a.pause();
  };
  const seek = (sec) => {
    const a = el.current;
    if (!src) return;
    const t = Math.max(0, length ? Math.min(length - 1, sec) : sec);
    jumping.current = true;
    steady.current = t;
    posRef.current = t;
    setTime(t);
    a.currentTime = t;
  };
  const skip = (s) => seek(steady.current + s);

  // An end well before the video's length is the browser losing its place, not the end: seen in
  // the car right after jumping to where the video was. Play on from the other source.
  const onEnd = () => {
    const a = el.current;
    const len = video.duration || a.duration || 0;
    if (!len || steady.current >= len - 10) return onEnded();
    earlyEnds.current += 1;
    note(`audio player ${video.id}: the browser ended it at ${a.currentTime.toFixed(0)}s (its length ${a.duration.toFixed(0)}s) `
      + `while playing at ${steady.current.toFixed(0)}s of ${len}s; playing on from there (try ${earlyEnds.current})`);
    if (earlyEnds.current > 2) {
      setErr('เล่นเสียงต่อไม่ได้ ลองกดย้อนกลับแล้วเปิดใหม่');
      return undefined;
    }
    const other = src === direct ? blobUrl.current : direct;
    if (other) { switchTo(other, 'ended early'); return undefined; }
    jumping.current = true;
    a.currentTime = steady.current;
    a.play().catch(() => setNeedTap(true));
    return undefined;
  };

  if (video?.live) return <div class="audio-view"><p>ไลฟ์สดฟังแบบเสียงอย่างเดียวไม่ได้ กลับมาดูเมื่อรถจอด</p></div>;

  const len = video.duration || length;
  const loaded = copy?.ready ? len : Math.max(bufEnd, copy?.pct ? (len * copy.pct) / 100 : 0);

  return (
    <div class="audio-view">
      <audio
        ref={el}
        src={src || undefined}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={onEnd}
        onError={() => {
          note(`audio player ${video.id}: media error ${el.current?.error?.code ?? '?'} ${el.current?.error?.message ?? ''}`);
          // Streaming failed while the copy is still on its way: it takes over when it arrives.
          if (src === direct && copy && !copy.failed && !copy.ready) { setLoading('สัญญาณไม่ดี กำลังโหลดลงเครื่องให้ครบ…'); return; }
          if (src === direct && blobUrl.current) { switchTo(blobUrl.current, 'streaming failed'); return; }
          setErr('เล่นเสียงไม่ได้ (ดูรายละเอียดที่ ตั้งค่า > Debug log)');
        }}
      />
      {video.thumb && <img class="cover" src={video.thumb} alt="" referrerpolicy="no-referrer" />}
      <div class="audio-title">{video.title}</div>
      <div class="muted">{video.channelTitle}</div>
      <div class="audio-seek">
        <SeekBar time={time} duration={len} loaded={loaded} onSeek={seek} />
      </div>
      <div class="audio-controls">
        <button class="btn round" onClick={() => skip(-15)}>−15</button>
        <button class="btn round primary huge" onClick={toggle}>{playing ? '❚❚' : '▶'}</button>
        <button class="btn round" onClick={() => skip(30)}>+30</button>
        <button class="btn round" onClick={onNext}>⏭</button>
      </div>
      {loading && <><div class="spinner" /><p class="muted">{loading}</p></>}
      {!loading && copy && (
        <p class="muted audio-note">
          {copy.ready ? '✓ อยู่ในเครื่องแล้ว · สัญญาณหลุดก็ฟังต่อได้'
            : copy.failed ? 'เล่นจากเซิร์ฟเวอร์โดยตรง'
              : `กำลังโหลดลงเครื่อง ${copy.pct}% (ระหว่างนี้ฟังได้เลย)`}
        </p>
      )}
      {needTap && <p class="muted">แตะ ▶ เพื่อเริ่มเล่น</p>}
      {err && <p class="error">{err}</p>}
    </div>
  );
}

export function Player({ id, me }) {
  const [video, setVideo] = useState(() => getQueue().find((v) => v.id === id) || { id, title: '' });
  // Each driver chooses in Settings whether a video opens with its picture or as sound only.
  const [mode, setMode] = useState(() => (me?.audioEnabled && me?.profile?.startMode === 'audio' ? 'audio' : 'video'));
  const [useFallback, setUseFallback] = useState(false);
  const posRef = useRef(0);
  const [start, setStart] = useState(0);

  useEffect(() => { posRef.current = 0; setStart(0); setUseFallback(false); }, [id]);

  // A live stream has no sound-only mode.
  useEffect(() => { if (video?.live && mode === 'audio') setMode('video'); }, [video?.live]);

  useEffect(() => {
    let alive = true;
    api(`video/${id}`).then((d) => alive && d.video && setVideo(d.video)).catch(() => {});
    return () => { alive = false; };
  }, [id]);

  // The list the video was opened from: previous and next move along it.
  const queue = getQueue();
  const at = queue.findIndex((v) => v.id === id);
  const prevVideo = at > 0 ? queue[at - 1] : null;
  const nextVideo = at >= 0 ? queue[at + 1] || null : null;
  const openVideo = (v) => go(`/watch/${v.id}`, { replace: true });
  const next = () => {
    if (nextVideo) openVideo(nextVideo);
    return !!nextVideo;
  };
  // Back to the page the player was opened from; straight home if it was opened directly.
  const back = () => (history.length > 1 ? history.back() : go('/'));
  const ended = () => {
    endedRef.current = true;
    reportPlayback({ id, event: 'end', mode: shown, position: posRef.current, duration: durationRef.current });
    // The driver chooses, in Settings, between the next one and the home page.
    const goOn = mode === 'audio' ? me.profile?.autoplayAudio ?? true : me.profile?.autoplayVideo ?? false;
    if (goOn && next()) return;
    go('/');
  };

  const switchMode = (m) => {
    if (m === mode) return;
    setStart(posRef.current);
    setMode(m);
  };

  // Why the picture isn't drawn by the canvas player, if it isn't.
  const noCanvas = video?.live ? 'live stream'
    : useFallback ? 'the canvas player failed'
      : me?.videoStreamEnabled === false ? 'canvas player turned off in Settings'
        : supportsWebCodecs() ? ''
          : window.isSecureContext ? 'this browser has no WebCodecs' : 'not opened over https';
  const useCanvas = !noCanvas;
  const shown = mode === 'audio' ? 'audio' : useCanvas ? 'canvas' : 'youtube';

  const durationRef = useRef(0);
  durationRef.current = video.duration || 0;
  const endedRef = useRef(false);

  // Tells the server log what is playing, and every 30 seconds how far it got.
  useEffect(() => {
    endedRef.current = false;
    const report = (event) => reportPlayback({
      id, event, mode: shown, position: posRef.current, duration: durationRef.current, reason: shown === 'youtube' ? noCanvas : '',
    });
    report('start');
    let last = posRef.current;
    const timer = setInterval(() => {
      if (endedRef.current) return;
      report(Math.abs(posRef.current - last) < 1 ? 'waiting' : 'playing');
      last = posRef.current;
    }, 30_000);
    return () => {
      clearInterval(timer);
      if (!endedRef.current) report('stop');
    };
  }, [id, shown]);

  return (
    <div class="player">
      <div class="modebar">
        <div class="nav">
          <button class="btn" onClick={back} title="กลับไปหน้าที่เปิดมา">← กลับ</button>
          <button class="btn" onClick={() => go('/')} title="หน้าแรก">🏠 หน้าแรก</button>
          <button class="btn" disabled={!prevVideo} onClick={() => openVideo(prevVideo)} title={prevVideo?.title || 'ไม่มีคลิปก่อนหน้า'}>⏮ ก่อนหน้า</button>
          <button class="btn" disabled={!nextVideo} onClick={() => openVideo(nextVideo)} title={nextVideo?.title || 'ไม่มีคลิปถัดไป'}>⏭ ถัดไป</button>
        </div>
        <div class="seg">
          <button class={`btn ${mode === 'video' ? 'primary' : ''}`} onClick={() => switchMode('video')}>📺 วิดีโอ</button>
          {me.audioEnabled && (
            <button class={`btn ${mode === 'audio' ? 'primary' : ''}`} onClick={() => switchMode('audio')}>🎧 เสียงอย่างเดียว</button>
          )}
        </div>
      </div>
      {mode === 'video'
        ? (useCanvas
          ? <CanvasVideoView key={`c-${id}`} id={id} duration={video.duration} start={start} posRef={posRef} bufferSec={me.bufferSec || 60} onEnded={ended} onFallback={() => { setStart(posRef.current); setUseFallback(true); }} />
          : <IFrameVideoView key={`v-${id}`} id={id} start={start} posRef={posRef} onEnded={ended} />)
        : <AudioView key={`a-${id}`} video={video} start={start} posRef={posRef} onEnded={ended} onNext={next} />}
      {mode === 'video' && <div class="video-info"><div class="audio-title">{video.title}</div><div class="muted">{video.channelTitle}</div></div>}
    </div>
  );
}

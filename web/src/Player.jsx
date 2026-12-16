import { useEffect, useRef, useState } from 'preact/hooks';
import { api, getQueue, upNext } from './api.js';
import { go } from './router.js';
import { CanvasVideoView } from './CanvasVideoView.jsx';
import { supportsWebCodecs } from './canvasEngine.js';
import { note, reportPlayback } from './log.js';
import { downloadLabel, fetchWhole, waitForDownload } from './download.js';
import { SeekBar, Transport, mmss, useControl, useQueued } from './components.jsx';
import { useDevice } from './device.js';
import { Icon } from './icons.jsx';
import { afterEnd, chooseNext, leavesQueue } from './playback.js';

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

function AudioView({ video, start, posRef, onEnded, onNext, onPrev, hasNext, hasPrev, onControl }) {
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
    if (!a) return undefined;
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
  useControl(onControl, playing, toggle);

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
      <div class="audio-controls">
        <Transport playing={playing} onToggle={toggle} onSkip={skip} onPrev={onPrev} onNext={onNext} hasPrev={hasPrev} hasNext={hasNext}>
          <SeekBar time={time} duration={len} loaded={loaded} onSeek={seek} />
        </Transport>
      </div>
      {loading && <><div class="spinner" /><p class="muted">{loading}</p></>}
      {!loading && copy && (
        <p class="muted audio-note">
          {copy.ready ? '✓ อยู่ในเครื่องแล้ว · สัญญาณหลุดก็ฟังต่อได้'
            : copy.failed ? 'เล่นจากเซิร์ฟเวอร์โดยตรง'
              : `กำลังโหลดลงเครื่อง ${copy.pct}% (ระหว่างนี้ฟังได้เลย)`}
        </p>
      )}
      {needTap && <p class="muted">แตะปุ่มเล่นเพื่อเริ่ม</p>}
      {err && <p class="error">{err}</p>}
    </div>
  );
}

// A live stream's sound, relayed by the server as it airs: a plain <audio> element keeps playing
// while driving, where the YouTube player stops. It always plays at the live edge: no seeking, and
// play after a pause joins the live again instead of carrying on from where it stopped.
const STALL_SEC = 8; // no sound for this long counts as a dropped connection
const CONNECT_SEC = 30; // the first sound of a connection may take this long (yt-dlp finds the feed)
const MAX_TRIES = 5; // reconnects in a row before giving up
const GOOD_SEC = 30; // playing this long resets the count

function LiveAudioView({ video, posRef, onControl }) {
  const el = useRef(null);
  const [src, setSrc] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [needTap, setNeedTap] = useState(false);
  const [status, setStatus] = useState('กำลังเชื่อมต่อไลฟ์…');
  const [err, setErr] = useState(null);
  const [listened, setListened] = useState(0);
  const want = useRef(true); // the driver wants sound: not paused
  const tries = useRef(0);
  const retry = useRef(null);
  const heard = useRef(false); // whether this connection has given any sound yet
  const needTapRef = useRef(false);
  needTapRef.current = needTap;
  const base = `/api/live-audio/${video.id}`;
  // A new address each time, so the browser opens a new connection instead of reusing the old one.
  const connect = () => { heard.current = false; setSrc(`${base}?at=${Date.now()}`); };

  const stop = () => {
    const a = el.current;
    if (!a) return;
    a.pause();
    a.removeAttribute('src');
    a.load(); // drops the pause event the line above queued
    setPlaying(false);
    setSrc(null);
  };

  const reconnect = (why, check = false) => {
    if (retry.current || !want.current) return;
    tries.current += 1;
    if (tries.current > MAX_TRIES) {
      note(`live audio ${video.id}: gave up after ${MAX_TRIES} reconnects (${why})`);
      stop();
      setStatus(null);
      setErr('ฟังไลฟ์ต่อไม่ได้ ลองกดย้อนกลับแล้วเปิดใหม่');
      return;
    }
    note(`live audio ${video.id}: reconnecting (${why}), try ${tries.current}`);
    setStatus('สัญญาณหลุด กำลังเชื่อมต่อใหม่…');
    retry.current = setTimeout(async () => {
      retry.current = null;
      if (!want.current) return;
      // The player can't tell why the server refused; ask it, to tell a live that ended.
      if (check) {
        try {
          const ac = new AbortController();
          const res = await fetch(base, { signal: ac.signal });
          ac.abort();
          if (res.status === 410) {
            note(`live audio ${video.id}: the live has ended`);
            stop();
            setStatus(null);
            setErr('ไลฟ์นี้จบแล้ว');
            return;
          }
        } catch { /* offline: try again anyway */ }
      }
      connect();
    }, 2000);
  };

  useEffect(() => {
    want.current = true;
    tries.current = 0;
    connect();
    // Once a second: count the time listened, and notice sound that has stopped coming.
    let last = -1;
    let on = null; // the connection being watched
    let still = 0;
    let good = 0;
    let total = 0;
    const tick = setInterval(() => {
      const a = el.current;
      // Waiting on the driver (paused, or a tap to start) is not a dropped connection.
      if (!a || !want.current || retry.current || !a.getAttribute('src') || needTapRef.current) { still = 0; return; }
      // A new connection starts its clock from 0.
      if (a.getAttribute('src') !== on) { on = a.getAttribute('src'); last = -1; still = 0; }
      if (a.currentTime > last + 0.2) {
        last = a.currentTime;
        heard.current = true;
        still = 0;
        total += 1;
        posRef.current = total;
        setListened(total);
        setStatus(null);
        if (++good >= GOOD_SEC) tries.current = 0;
      } else if (++still >= (heard.current ? STALL_SEC : CONNECT_SEC)) {
        still = 0;
        good = 0;
        reconnect(`no sound for ${heard.current ? STALL_SEC : CONNECT_SEC}s`);
      }
    }, 1000);
    return () => {
      want.current = false;
      clearInterval(tick);
      clearTimeout(retry.current);
      retry.current = null;
      stop();
    };
  }, [video.id]);

  const toggle = () => {
    const a = el.current;
    if (want.current && src) {
      // Paused: hang up, so nothing old piles up and the server stops relaying.
      want.current = false;
      clearTimeout(retry.current);
      retry.current = null;
      stop();
      setStatus(null);
      return;
    }
    want.current = true;
    tries.current = 0;
    setErr(null);
    if (src && a.paused) { a.play().then(() => setNeedTap(false), () => setNeedTap(true)); return; }
    setStatus('กำลังเชื่อมต่อไลฟ์…');
    connect();
  };
  useControl(onControl, playing, toggle);

  return (
    <div class="audio-view">
      <audio
        ref={el}
        src={src || undefined}
        preload="auto"
        onLoadedMetadata={() => {
          if (!want.current) return;
          el.current.play().then(() => setNeedTap(false), () => setNeedTap(true));
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => { setPlaying(false); reconnect('the stream ended'); }}
        onError={() => {
          if (!want.current || !el.current?.getAttribute('src')) return;
          note(`live audio ${video.id}: media error ${el.current?.error?.code ?? '?'} ${el.current?.error?.message ?? ''}`);
          reconnect('media error', true);
        }}
      />
      {video.thumb && <img class="cover" src={video.thumb} alt="" referrerpolicy="no-referrer" />}
      <div class="audio-title">{video.title}</div>
      <div class="muted">{video.channelTitle}</div>
      <div class="audio-time"><span class="live-tag">● สด</span> ฟังมาแล้ว {mmss(listened)}</div>
      <div class="audio-controls">
        <button class="btn round primary huge" aria-label={playing ? 'หยุดชั่วคราว' : 'เล่น'} onClick={toggle}><Icon name={playing ? 'pause' : 'play'} /></button>
      </div>
      {status && !err && <><div class="spinner" /><p class="muted">{status}</p></>}
      {needTap && !err && <p class="muted">แตะปุ่มเล่นเพื่อเริ่ม</p>}
      {err && <p class="error">{err}</p>}
    </div>
  );
}

// "full": the whole player, on the /watch page. Otherwise the same player stays mounted as a bar
// at the bottom of every other page, so the sound carries on while the driver looks for the next
// video. "onSelect" moves to another video without opening the full player; "onClose" stops.
export function Player({ id, me, full = true, onSelect, onClose }) {
  const phone = useDevice() === 'phone';
  // What the server said about the clip; until then, what the list it was opened from said.
  const [loaded, setVideo] = useState(null);
  const listed = getQueue().find((v) => v.id === id);
  const video = loaded?.id === id ? loaded : listed || { id, title: '' };
  // Sound only waits to know whether it is a live, which plays another way.
  const known = loaded?.id === id || !!listed;
  // Each driver chooses in Settings whether a video opens with its picture or as sound only.
  const [mode, setMode] = useState(() => (me?.audioEnabled && me?.profile?.startMode === 'audio' ? 'audio' : 'video'));
  const [useFallback, setUseFallback] = useState(false);
  const posRef = useRef(0);
  const [start, setStart] = useState(0);
  const [ctl, setCtl] = useState(null); // { playing, toggle } of the view, for the bar at the bottom

  useEffect(() => { posRef.current = 0; setStart(0); setUseFallback(false); }, [id]);

  useEffect(() => {
    let alive = true;
    api(`video/${id}`).then((d) => alive && setVideo(d.video || { id, title: '' }), () => alive && setVideo({ id, title: '' }));
    return () => { alive = false; };
  }, [id]);

  // The list the video was opened from: previous and next move along it.
  const list = getQueue();
  const at = list.findIndex((v) => v.id === id);
  const prevVideo = at > 0 ? list[at - 1] : null;
  // The shared queue (คิว) comes first: what was queued, on this screen or a phone, plays next.
  const shared = useQueued();
  const next = chooseNext({ id, queue: shared, list });
  // A video leaves the queue once the car starts playing it; a phone leaves the queue alone.
  useEffect(() => {
    let alive = true;
    upNext.list().then((videos) => (alive && leavesQueue({ id, queue: videos, phone }) ? upNext.remove(id) : null)).catch(() => {});
    return () => { alive = false; };
  }, [id]);
  // A video sent from a phone shows up as the next one within a few seconds.
  useEffect(() => {
    const timer = setInterval(() => upNext.list().catch(() => {}), 5000);
    return () => clearInterval(timer);
  }, []);

  const openVideo = (v) => (full ? go(`/watch/${v.id}`, { replace: true }) : onSelect?.(v.id));
  // Nothing next: the full player says so by disabling the button; the bar has nothing to show.
  const goNext = () => (next.video ? openVideo(next.video) : onClose?.());
  const goPrev = () => prevVideo && openVideo(prevVideo);
  // Back to the page the player was opened from; straight home if it was opened directly.
  const back = () => (history.length > 1 ? history.back() : go('/'));
  const ended = () => {
    endedRef.current = true;
    reportPlayback({ id, event: 'end', mode: shown, position: posRef.current, duration: durationRef.current });
    // A video queued meanwhile, maybe from a phone, always plays next; the list only if the
    // driver chose that in Settings.
    upNext.list().catch(() => shared).then((queue) => {
      const goOn = mode === 'audio' ? me.profile?.autoplayAudio ?? true : me.profile?.autoplayVideo ?? false;
      const v = afterEnd(chooseNext({ id, queue, list: getQueue() }), goOn);
      if (v) return openVideo(v);
      // Nothing more to play: the bar goes away, and the full player returns home.
      onClose?.();
      if (full) go('/');
      return null;
    });
  };

  const switchMode = (m) => {
    if (m === mode) return;
    // A live always plays at the live edge: there is no place to keep.
    setStart(video?.live ? 0 : posRef.current);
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

  const nav = { onPrev: goPrev, onNext: goNext, hasPrev: !!prevVideo, hasNext: !!next.video };
  const yt = shown === 'youtube';
  // The YouTube player has no controls of ours, so in the bar it stays as a small picture.
  const cls = `player${full ? '' : ' mini'}${!full && yt ? ' yt' : ''}`;

  return (
    <div class={cls}>
      {full && (
        <div class="modebar">
          <button class="btn" onClick={back} title="กลับไปหน้าที่เปิดมา"><Icon name="back" /> กลับ</button>
          <div class="seg">
            <button class={`btn ${mode === 'video' ? 'primary' : ''}`} onClick={() => switchMode('video')}><Icon name="video" /> วิดีโอ</button>
            {me.audioEnabled && (
              <button class={`btn ${mode === 'audio' ? 'primary' : ''}`} onClick={() => switchMode('audio')}><Icon name="headphones" /> เสียง<span class="long">อย่างเดียว</span></button>
            )}
          </div>
          <a class="btn queue-link" href="#/queue">คิว{shared.length > 0 && <span class="count">{shared.length}</span>}</a>
        </div>
      )}
      <div class="stage">
        {mode === 'video'
          ? (useCanvas
            ? <CanvasVideoView key={`c-${id}`} id={id} duration={video.duration} start={start} posRef={posRef} bufferSec={me.bufferSec || 60} onEnded={ended} onControl={setCtl} {...nav} onFallback={() => { setStart(posRef.current); setUseFallback(true); }} />
            : <IFrameVideoView key={`v-${id}`} id={id} start={start} posRef={posRef} onEnded={ended} />)
          : !known && !video?.live ? <div class="audio-view"><div class="spinner" /></div>
          : video?.live
            ? <LiveAudioView key={`l-${id}`} video={video} posRef={posRef} onControl={setCtl} />
            : <AudioView key={`a-${id}`} video={video} start={start} posRef={posRef} onEnded={ended} onControl={setCtl} {...nav} />}
        {full && yt && mode === 'video' && <Transport simple onPrev={goPrev} onNext={goNext} hasPrev={!!prevVideo} hasNext={!!next.video} />}
      </div>
      {full && (
        <div class="info-row">
          {mode === 'video' && <div class="video-info"><div class="audio-title">{video.title}</div><div class="muted">{video.channelTitle}</div></div>}
          {next.video && (
            <button class="next-strip" onClick={() => openVideo(next.video)} aria-label={`เล่นถัดไป: ${next.video.title}`}>
              {next.video.thumb && <img src={next.video.thumb} alt="" referrerpolicy="no-referrer" />}
              <span class="next-text"><span class="next-label">ถัดไป{next.from === 'queue' ? ' · จากคิว' : ''}</span><span class="next-title">{next.video.title}</span></span>
            </button>
          )}
        </div>
      )}
      {!full && (
        <div class="minibar">
          <button class="mini-open" onClick={() => go(`/watch/${id}`)} aria-label="เปิดหน้าเล่น">
            {video.thumb && <img class="mini-thumb" src={video.thumb} alt="" referrerpolicy="no-referrer" />}
            <span class="mini-text">
              <span class="mini-title">{video.title || '…'}</span>
              <span class="muted small">{video.channelTitle}</span>
            </span>
          </button>
          {ctl && <button class="btn round primary" aria-label={ctl.playing ? 'หยุดชั่วคราว' : 'เล่น'} onClick={ctl.toggle}><Icon name={ctl.playing ? 'pause' : 'play'} /></button>}
          <button class="btn round" aria-label="คลิปถัดไป" onClick={goNext}><Icon name="next" /></button>
          <button class="btn round" aria-label="ปิดเครื่องเล่น" onClick={onClose}><Icon name="close" /></button>
        </div>
      )}
    </div>
  );
}

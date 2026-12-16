import { useEffect, useRef, useState } from 'preact/hooks';
import { api, getShared, setQueue, upNext } from './api.js';
import { useDevice } from './device.js';
import { Icon } from './icons.jsx';
import { go } from './router.js';
import { ago, duration } from './format.js';

export function useApi(path, deps = [path]) {
  const [state, setState] = useState({ loading: true, data: null, error: null });
  useEffect(() => {
    if (!path) return undefined;
    let alive = true;
    setState({ loading: true, data: null, error: null });
    api(path).then(
      (data) => alive && setState({ loading: false, data, error: null }),
      (error) => alive && setState({ loading: false, data: null, error }),
    );
    return () => { alive = false; };
  }, deps);
  return state;
}

// 1:05 or 1:02:05
export const mmss = (t) => {
  const s = Math.max(0, Math.floor(t || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${m}:${String(r).padStart(2, '0')}`;
};

// The seek bar of both players: played in red and loaded ahead in grey on one bar, like
// YouTube's. Dragging moves only the time shown; letting go seeks. onScrub reports the time
// being dragged to (null when let go), for controls that act on the time shown.
export function SeekBar({ time, duration = 0, loaded = 0, onSeek, onScrub }) {
  const [scrub, setScrub] = useState(null);
  const shown = scrub ?? time;
  const max = duration > 0 ? duration : Math.max(100, Math.ceil(shown));
  const played = Math.min(100, (100 * shown) / max);
  const ahead = Math.max(played, Math.min(100, (100 * loaded) / max));
  const drag = (v) => { setScrub(v); onScrub?.(v); };
  return (
    <>
      <input
        class="scrubber"
        style={{ '--track': `linear-gradient(to right, var(--progress) ${played}%, var(--loaded) ${played}%, var(--loaded) ${ahead}%, var(--track-rest) ${ahead}%)` }}
        type="range"
        min={0}
        max={max}
        step={1}
        value={Math.min(max, Math.floor(shown))}
        onInput={(e) => drag(Number(e.currentTarget.value))}
        onChange={(e) => {
          const v = Number(e.currentTarget.value);
          drag(null);
          onSeek(v);
        }}
      />
      <span class="small muted time-label">{mmss(shown)}{duration > 0 ? ` / ${mmss(duration)}` : ''}</span>
    </>
  );
}

// Lets the mini player at the bottom of every page play and pause what the full player is
// playing: the view reports whether it plays, and a function to toggle it.
export function useControl(onControl, playing, toggle) {
  const ref = useRef(toggle);
  ref.current = toggle;
  useEffect(() => { onControl?.({ playing, toggle: () => ref.current() }); }, [playing]);
  useEffect(() => () => onControl?.(null), []);
}

// The one row of controls every player has: previous, back 15 s, play/pause, forward 30 s, next.
// "children" go beside it (the seek bar), or on their own row on a phone. "simple" keeps only
// previous and next, for the YouTube player that has its own play button and seek bar.
export function Transport({ playing, onToggle, onSkip, onPrev, onNext, hasPrev = true, hasNext = true, simple = false, children }) {
  return (
    <div class="transport">
      <div class="tp-buttons">
        <button class="btn round" aria-label="คลิปก่อนหน้า" disabled={!hasPrev} onClick={onPrev}><Icon name="prev" /></button>
        {!simple && <button class="btn round" aria-label="ย้อนหลัง 15 วินาที" onClick={() => onSkip(-15)}>−15</button>}
        {!simple && <button class="btn round primary play" aria-label={playing ? 'หยุดชั่วคราว' : 'เล่น'} onClick={onToggle}><Icon name={playing ? 'pause' : 'play'} /></button>}
        {!simple && <button class="btn round" aria-label="ข้ามไป 30 วินาที" onClick={() => onSkip(30)}>+30</button>}
        <button class="btn round" aria-label="คลิปถัดไป" disabled={!hasNext} onClick={onNext}><Icon name="next" /></button>
      </div>
      {children && <div class="tp-seek">{children}</div>}
    </div>
  );
}

// A numpad for the PIN, big enough for the car screen; the digits of a keyboard work too.
// With "length" it hands over the PIN as soon as that many digits are typed; without it a ✓ key
// appears from 4 digits. "shake" (a number) shakes the dots and clears them, for a wrong PIN;
// "clear" (a number) only clears them.
export function PinPad({ length = 0, max = 10, min = 4, onComplete, disabled = false, shake = 0, clear = 0 }) {
  const [pin, setPinState] = useState('');
  const [shaking, setShaking] = useState(false);
  // Kept here as well: keys pressed quickly come before the page has redrawn.
  const pinRef = useRef('');
  const setPin = (p) => { pinRef.current = p; setPinState(p); };

  useEffect(() => {
    if (!shake) return undefined;
    setPin('');
    setShaking(true);
    const t = setTimeout(() => setShaking(false), 450);
    return () => clearTimeout(t);
  }, [shake]);
  useEffect(() => { if (clear) setPin(''); }, [clear]);

  const press = (key) => {
    if (disabled) return;
    const cur = pinRef.current;
    if (key === 'back') { setPin(cur.slice(0, -1)); return; }
    if (key === 'clear') { setPin(''); return; }
    if (key === 'ok') { if (cur.length >= min) onComplete(cur); return; }
    if (cur.length >= (length || max)) return;
    const next = cur + key;
    setPin(next);
    if (length && next.length === length) onComplete(next);
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.target?.tagName === 'INPUT' || e.target?.tagName === 'TEXTAREA') return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('back');
      else if (e.key === 'Escape') press('clear');
      else if (e.key === 'Enter' && !length) press('ok');
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const dots = length || Math.max(min, pin.length);
  return (
    <div class={`pinpad${disabled ? ' off' : ''}`}>
      <div class={`pin-dots${shaking ? ' shake' : ''}`} aria-label={`${pin.length} digits`}>
        {Array.from({ length: dots }, (_, i) => <span key={i} class={i < pin.length ? 'on' : ''} />)}
      </div>
      <div class="pin-keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
          <button type="button" key={k} class="btn" disabled={disabled} onClick={() => press(k)}>{k}</button>
        ))}
        <button type="button" class="btn" disabled={disabled || !pin} onClick={() => press('back')} aria-label="ลบ">⌫</button>
        <button type="button" class="btn" disabled={disabled} onClick={() => press('0')}>0</button>
        {length
          ? <button type="button" class="btn" disabled={disabled || !pin} onClick={() => press('clear')} aria-label="ล้าง">✕</button>
          : <button type="button" class="btn primary" disabled={disabled || pin.length < min} onClick={() => press('ok')} aria-label="ตกลง">✓</button>}
      </div>
    </div>
  );
}

export const Loading = () => <div class="center muted"><div class="spinner" />กำลังโหลด…</div>;

export function ErrorBox({ error }) {
  if (!error) return null;
  return (
    <div class="error">
      <b>มีปัญหา:</b> {error.message}
      {error.status === 409 && <div><a href="#/connect">เชื่อมต่อ Google อีกครั้ง</a></div>}
    </div>
  );
}

// ---- the shared queue, as every card shows it ----

// The videos in the queue now, kept up to date from the one store in api.js.
export function useQueued() {
  const [list, setList] = useState(getShared);
  useEffect(() => {
    const on = (e) => setList(e.detail);
    addEventListener('tp:upnext', on);
    setList(getShared());
    return () => removeEventListener('tp:upnext', on);
  }, []);
  return list;
}

// A short message at the bottom, with an undo when there is something to undo.
export const toast = (text, undo) => dispatchEvent(new CustomEvent('tp:toast', { detail: { text, undo } }));

export function Toast() {
  const [t, setT] = useState(null);
  useEffect(() => {
    let timer;
    const on = (e) => { clearTimeout(timer); setT(e.detail); timer = setTimeout(() => setT(null), 5000); };
    addEventListener('tp:toast', on);
    return () => { removeEventListener('tp:toast', on); clearTimeout(timer); };
  }, []);
  if (!t) return null;
  const undo = () => { setT(null); Promise.resolve(t.undo()).catch(() => toast('เลิกทำไม่ได้')); };
  return (
    <div class="toast" role="status">
      <span>{t.text}</span>
      {t.undo && <button class="btn" onClick={undo}>เลิกทำ</button>}
    </div>
  );
}

// Adds a video to the queue and says so, with an undo; one that is already there is only said.
export async function queueWithUndo(video) {
  if (getShared().some((v) => v.id === video.id)) { toast('วิดีโอนี้อยู่ในคิวแล้ว'); return; }
  try {
    await upNext.add(video.id);
    toast('เพิ่มในคิวแล้ว', () => upNext.remove(video.id));
  } catch (e) { toast(e.status === 400 && /full/.test(e.message) ? 'คิวเต็มแล้ว' : `เพิ่มในคิวไม่ได้: ${e.message}`); }
}

// A question answered inside the page, instead of the browser's confirm() box that the car
// browser may not show. Resolves true for the yes button.
export const ask = (text, yes = 'ตกลง') => new Promise((resolve) => {
  dispatchEvent(new CustomEvent('tp:ask', { detail: { text, yes, resolve } }));
});

export function AskHost() {
  const [q, setQ] = useState(null);
  useEffect(() => {
    const on = (e) => setQ(e.detail);
    addEventListener('tp:ask', on);
    return () => removeEventListener('tp:ask', on);
  }, []);
  if (!q) return null;
  const answer = (v) => { setQ(null); q.resolve(v); };
  return (
    <div class="ask-back" onClick={() => answer(false)}>
      <div class="ask" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <p>{q.text}</p>
        <div class="ask-buttons">
          <button class="btn" autofocus onClick={() => answer(false)}>ยกเลิก</button>
          <button class="btn primary" onClick={() => answer(true)}>{q.yes}</button>
        </div>
      </div>
    </div>
  );
}

// "+ คิว" on a card: adds the video to the shared queue, and takes it out again once it is there.
function QueueButton({ id }) {
  const queued = useQueued().some((v) => v.id === id);
  const [state, setState] = useState(''); // '', 'busy', 'error'
  const flip = async (e) => {
    e.stopPropagation();
    if (state === 'busy') return;
    setState('busy');
    try { await (queued ? upNext.remove(id) : upNext.add(id)); setState(''); } catch { setState('error'); }
  };
  return (
    <button class={`queue-add ${queued ? 'done' : ''} ${state}`} onClick={flip} title={queued ? 'เอาออกจากคิว' : 'เพิ่มในคิว'}>
      {state === 'busy' ? '…' : state === 'error' ? 'ลองใหม่' : queued ? <><Icon name="check" /> ในคิว</> : '+ คิว'}
    </button>
  );
}

const Thumb = ({ v }) => (
  <div class="thumb">
    <img src={v.thumb} alt="" loading="lazy" referrerpolicy="no-referrer" />
    {v.live ? <span class="badge live">LIVE</span> : v.duration ? <span class="badge">{duration(v.duration)}</span> : null}
  </div>
);

export function VideoGrid({ videos, emptyText = 'ไม่มีวิดีโอ', shorts = false }) {
  const phone = useDevice() === 'phone';
  const queued = useQueued();
  if (!videos?.length) return <div class="center muted">{emptyText}</div>;
  // The whole list, so the player can go back as well as on.
  const open = (i) => { setQueue(videos); go(`/watch/${videos[i].id}`); };

  // On a phone a tap fills the queue and a separate button plays, since the phone is for finding.
  if (phone) {
    return (
      <div class="rows">
        {videos.map((v, i) => {
          const inQueue = queued.some((q) => q.id === v.id);
          return (
            <div class="row-card" key={v.id}>
              <button class="row-main" onClick={() => queueWithUndo(v)} aria-label={`เพิ่มในคิว: ${v.title}`}>
                <Thumb v={v} />
                <span class="row-text">
                  <span class="title">{v.title}</span>
                  <span class="meta">{inQueue && <b class="in-queue"><Icon name="check" /> ในคิว · </b>}{v.channelTitle}{v.published && !v.live ? ` · ${ago(v.published)}` : ''}</span>
                </span>
              </button>
              <button class="row-play" onClick={() => open(i)} aria-label={`เล่นบนเครื่องนี้: ${v.title}`}><Icon name="play" /></button>
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div class={shorts ? 'grid shorts' : 'grid'}>
      {videos.map((v, i) => (
        <div class="card-wrap" key={v.id}>
          <button class="card" onClick={() => open(i)}>
            <Thumb v={v} />
            <div class="title">{v.title}</div>
            <div class="meta">
              {v.channelId
                ? <a href={`#/channel/${v.channelId}`} onClick={(e) => e.stopPropagation()}>{v.channelTitle}</a>
                : v.channelTitle}
              {v.published && !v.live ? ` · ${ago(v.published)}` : ''}
            </div>
          </button>
          <QueueButton id={v.id} />
        </div>
      ))}
    </div>
  );
}

export function MoreButton({ token, onMore }) {
  if (!token) return null;
  return <div class="center"><button class="btn" onClick={() => onMore(token)}>โหลดเพิ่ม</button></div>;
}

// List with "load more" for endpoints that return { videos, nextPageToken }.
export function PagedVideos({ path, header, emptyText }) {
  const [pages, setPages] = useState([]);
  const [token, setToken] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const load = (pageToken) => {
    setLoading(true);
    const sep = path.includes('?') ? '&' : '?';
    api(pageToken ? `${path}${sep}pageToken=${pageToken}` : path).then((d) => {
      setPages((p) => (pageToken ? [...p, ...d.videos] : d.videos));
      setToken(d.nextPageToken || null);
      header?.(d);
      setLoading(false);
    }, (e) => { setError(e); setLoading(false); });
  };
  useEffect(() => { setPages([]); setError(null); load(null); }, [path]);
  return (
    <>
      <ErrorBox error={error} />
      {pages.length > 0 && <VideoGrid videos={pages} />}
      {loading ? <Loading /> : !error && pages.length === 0 ? <div class="center muted">{emptyText || 'ไม่มีวิดีโอ'}</div> : null}
      {!loading && <MoreButton token={token} onMore={load} />}
    </>
  );
}

import { useEffect, useState } from 'preact/hooks';
import { api, setQueue } from './api.js';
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

export function VideoGrid({ videos, emptyText = 'ไม่มีวิดีโอ', shorts = false }) {
  if (!videos?.length) return <div class="center muted">{emptyText}</div>;
  // The whole list, so the player can go back as well as on.
  const open = (i) => { setQueue(videos); go(`/watch/${videos[i].id}`); };
  return (
    <div class={shorts ? 'grid shorts' : 'grid'}>
      {videos.map((v, i) => (
        <button class="card" key={v.id} onClick={() => open(i)}>
          <div class="thumb">
            <img src={v.thumb} alt="" loading="lazy" referrerpolicy="no-referrer" />
            {v.live ? <span class="badge live">LIVE</span> : v.duration ? <span class="badge">{duration(v.duration)}</span> : null}
          </div>
          <div class="title">{v.title}</div>
          <div class="meta">
            {v.channelId
              ? <a href={`#/channel/${v.channelId}`} onClick={(e) => e.stopPropagation()}>{v.channelTitle}</a>
              : v.channelTitle}
            {v.published && !v.live ? ` · ${ago(v.published)}` : ''}
          </div>
        </button>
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

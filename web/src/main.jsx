import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import './styles.css';
import { api, setQueue, upNext } from './api.js';
import { useRoute, go } from './router.js';
import { Loading } from './components.jsx';
import { Player } from './Player.jsx';
import { Avatar, Channel, Connect, Home, Liked, Login, Playlist, Playlists, Profiles, Queue, Search, Settings, Setup, Subscriptions } from './pages.jsx';

const TABS = [
  ['/', 'หน้าแรก'],
  ['/queue', 'คิว'],
  ['/subscriptions', 'ช่องที่ติดตาม'],
  ['/playlists', 'เพลย์ลิสต์'],
  ['/search', 'ค้นหา'],
  ['/settings', 'ตั้งค่า'],
];

function App() {
  const route = useRoute();
  const [me, setMe] = useState(undefined); // undefined = loading, null = need login
  const [picked, setPicked] = useState(false); // asked again every time the app is opened
  const [queued, setQueued] = useState(0); // how many videos wait in the shared queue
  const refresh = async () => {
    try {
      const setup = await api('setup');
      setMe(setup.required ? { setup } : await api('me'));
    } catch (e) { setMe(e.status === 401 ? null : { error: e }); }
  };

  useEffect(() => {
    refresh();
    const on = () => setMe(null);
    addEventListener('tp:unauthorized', on);
    const count = (e) => setQueued(e.detail.length);
    addEventListener('tp:upnext', count);
    return () => { removeEventListener('tp:unauthorized', on); removeEventListener('tp:upnext', count); };
  }, []);
  // The count on the tab, for the driver picked; it changes with that driver.
  const ready = me && !me.setup && !me.error && me.google?.connected;
  useEffect(() => { if (ready) upNext.list().catch(() => {}); }, [ready, me?.profile?.id]);

  if (me === undefined) return <Loading />;
  if (me === null) return <Login onDone={refresh} />;
  if (me.setup) return <Setup locked={me.setup.locked} onDone={refresh} />;
  if (me.error) return <div class="error">{me.error.message}</div>;

  const [first, second] = route.parts;
  const signedIn = async () => { await refresh(); setPicked(true); setQueue([]); go('/'); };
  if (first === 'connect') {
    return <Connect key={second || ''} me={me} profile={second} onDone={signedIn} onCancel={me.profiles.length ? () => go('/') : null} />;
  }
  if (!picked && me.profiles.length > 1) {
    return <Profiles me={me} onPick={async () => { await refresh(); setPicked(true); }} onAdd={() => { setPicked(true); go('/connect/new'); }} />;
  }
  if (!me.google.connected && first !== 'settings') {
    return (
      <>
        {me.profiles.length > 1 && <div class="center"><button class="btn" onClick={() => setPicked(false)}>เปลี่ยนคนขับ</button></div>}
        <Connect me={me} onDone={signedIn} />
      </>
    );
  }

  let page;
  switch (first) {
    case undefined: page = <Home />; break;
    case 'subscriptions': page = <Subscriptions />; break;
    case 'channel': page = <Channel id={second} />; break;
    case 'queue': page = <Queue />; break;
    case 'playlists': page = <Playlists />; break;
    case 'playlist': page = <Playlist id={second} />; break;
    case 'liked': page = <Liked />; break;
    case 'search': page = <Search q={route.query.q} />; break;
    case 'settings': page = <Settings me={me} onChange={refresh} />; break;
    case 'watch': return <Player id={second} me={me} />;
    default: page = <div class="center muted">ไม่พบหน้านี้</div>;
  }

  const active = '/' + (first || '');
  return (
    <>
      <nav class="tabs">
        {TABS.map(([path, label]) => (
          <a key={path} href={`#${path}`} class={active === path ? 'active' : ''}>
            {label}{path === '/queue' && queued > 0 && <span class="count">{queued}</span>}
          </a>
        ))}
        {me.profile && (
          <button class="who" title="เปลี่ยนคนขับ" onClick={() => { setPicked(false); if (me.profiles.length < 2) go('/settings'); }}>
            <Avatar profile={me.profile} /><span>{me.profile.name}</span>
          </button>
        )}
      </nav>
      <main key={me.profile?.id}>{page}</main>
    </>
  );
}

render(<App />, document.getElementById('app'));

import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import './styles.css';
import { api } from './api.js';
import { useRoute, go } from './router.js';
import { Loading } from './components.jsx';
import { Player } from './Player.jsx';
import { Channel, Connect, Home, Liked, Login, Playlist, Playlists, Search, Settings, Setup, Subscriptions } from './pages.jsx';

const TABS = [
  ['/', 'หน้าแรก'],
  ['/subscriptions', 'ช่องที่ติดตาม'],
  ['/playlists', 'เพลย์ลิสต์'],
  ['/search', 'ค้นหา'],
  ['/settings', 'ตั้งค่า'],
];

function App() {
  const route = useRoute();
  const [me, setMe] = useState(undefined); // undefined = loading, null = need login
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
    return () => removeEventListener('tp:unauthorized', on);
  }, []);

  if (me === undefined) return <Loading />;
  if (me === null) return <Login onDone={refresh} />;
  if (me.setup) return <Setup locked={me.setup.locked} onDone={refresh} />;
  if (me.error) return <div class="error">{me.error.message}</div>;

  const [first, second] = route.parts;
  if (!me.google.connected && first !== 'settings') {
    return <Connect me={me} onDone={() => { refresh(); go('/'); }} />;
  }

  let page;
  switch (first) {
    case undefined: page = <Home />; break;
    case 'subscriptions': page = <Subscriptions />; break;
    case 'channel': page = <Channel id={second} />; break;
    case 'playlists': page = <Playlists />; break;
    case 'playlist': page = <Playlist id={second} />; break;
    case 'liked': page = <Liked />; break;
    case 'search': page = <Search q={route.query.q} />; break;
    case 'settings': page = <Settings me={me} onChange={refresh} />; break;
    case 'connect': page = <Connect me={me} onDone={() => { refresh(); go('/'); }} />; break;
    case 'watch': return <Player id={second} me={me} />;
    default: page = <div class="center muted">ไม่พบหน้านี้</div>;
  }

  const active = '/' + (first || '');
  return (
    <>
      <nav class="tabs">
        {TABS.map(([path, label]) => (
          <a key={path} href={`#${path}`} class={active === path ? 'active' : ''}>{label}</a>
        ))}
      </nav>
      <main>{page}</main>
    </>
  );
}

render(<App />, document.getElementById('app'));

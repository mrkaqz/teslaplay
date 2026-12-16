import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import './styles.css';
import { api, setQueue, upNext } from './api.js';
import { useRoute, go } from './router.js';
import { AskHost, Loading, Toast, toast } from './components.jsx';
import { useDevice } from './device.js';
import { Player } from './Player.jsx';
import { Avatar, Channel, Connect, Home, Liked, Login, Playlist, Playlists, Profiles, Queue, Search, Settings, Setup, Subscriptions } from './pages.jsx';

// The tabs along the top of the car's screen.
const TABS = [
  ['/', 'หน้าแรก'],
  ['/queue', 'คิว'],
  ['/subscriptions', 'ช่องที่ติดตาม'],
  ['/playlists', 'เพลย์ลิสต์'],
  ['/search', 'ค้นหา'],
  ['/settings', 'ตั้งค่า'],
];
// The menu at the bottom of a phone; the rest is behind เพิ่มเติม.
const PHONE_TABS = [['/', 'หน้าแรก'], ['/search', 'ค้นหา'], ['/queue', 'คิว']];
const MORE = [['/subscriptions', 'ช่องที่ติดตาม'], ['/playlists', 'เพลย์ลิสต์'], ['/settings', 'ตั้งค่า']];

// A link sent with the Share button of an Android phone arrives as ?title=&text=&url= on the
// address. Keep it for after the login and the choice of driver, and clear the address.
const SHARE_KEY = 'tp:share';
function keepShared() {
  try {
    const q = new URLSearchParams(location.search);
    const text = ['url', 'text', 'title'].map((k) => q.get(k)).filter(Boolean).join(' ');
    if (!text) return;
    sessionStorage.setItem(SHARE_KEY, text);
    history.replaceState(null, '', `${location.pathname}${location.hash}`);
  } catch { /* storage blocked: the link is lost, the rest still works */ }
}
keepShared();

async function addShared() {
  let text = null;
  try { text = sessionStorage.getItem(SHARE_KEY); sessionStorage.removeItem(SHARE_KEY); } catch { /* none */ }
  if (!text) return;
  try {
    const before = new Set((await upNext.list()).map((v) => v.id));
    const after = await upNext.add(text);
    const added = after.find((v) => !before.has(v.id));
    if (added) toast('เพิ่มในคิวแล้ว', () => upNext.remove(added.id));
    else toast('วิดีโอนี้อยู่ในคิวแล้ว');
    go('/queue');
  } catch (e) {
    toast(e.status === 400 && /link/.test(e.message) ? 'ลิงก์ที่แชร์ไม่ใช่วิดีโอ YouTube' : `เพิ่มในคิวไม่ได้: ${e.message}`);
  }
}

function PhoneMenu({ me, active, queued, onDriver }) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [active]);
  return (
    <>
      {open && (
        <div class="more-back" onClick={() => setOpen(false)}>
          <div class="more-sheet" role="menu" onClick={(e) => e.stopPropagation()}>
            {MORE.map(([path, label]) => <a key={path} role="menuitem" href={`#${path}`} class={active === path ? 'active' : ''}>{label}</a>)}
            {me.profile && (
              <button role="menuitem" class="who" onClick={() => { setOpen(false); onDriver(); }}>
                <Avatar profile={me.profile} /><span>คนขับ: {me.profile.name} · เปลี่ยน</span>
              </button>
            )}
          </div>
        </div>
      )}
      <nav class="bottom-menu" aria-label="เมนูหลัก">
        {PHONE_TABS.map(([path, label]) => (
          <a key={path} href={`#${path}`} class={active === path ? 'active' : ''}>
            {label}{path === '/queue' && queued > 0 && <span class="count">{queued}</span>}
          </a>
        ))}
        <button class={MORE.some(([p]) => p === active) || open ? 'active' : ''} aria-expanded={open} onClick={() => setOpen(!open)}>เพิ่มเติม</button>
      </nav>
    </>
  );
}

function App() {
  const route = useRoute();
  const phone = useDevice() === 'phone';
  const [me, setMe] = useState(undefined); // undefined = loading, null = need login
  const [picked, setPicked] = useState(false); // asked again every time the app is opened
  const [queued, setQueued] = useState(0); // how many videos wait in the shared queue
  const [playing, setPlaying] = useState(null); // the video the player holds while other pages show
  const dropped = useRef(null); // a video that just ended or was closed: not to be held again
  const wasWatch = useRef(false);
  const launch = useRef(0); // counts playbacks started from a page, each with a fresh player
  const refresh = async () => {
    try {
      const setup = await api('setup');
      setMe(setup.required ? { setup } : await api('me'));
    } catch (e) { setMe(e.status === 401 ? null : { error: e }); }
  };

  const [first, second] = route.parts;
  const isWatch = first === 'watch' && !!second;
  const ready = !!me && !me.setup && !me.error && !!me.google?.connected;
  // Signed in and a driver chosen: what the player may play for.
  const usable = ready && (picked || me.profiles.length < 2) && first !== 'connect';

  useEffect(() => {
    refresh();
    const on = () => setMe(null);
    addEventListener('tp:unauthorized', on);
    const count = (e) => setQueued(e.detail.length);
    addEventListener('tp:upnext', count);
    return () => { removeEventListener('tp:unauthorized', on); removeEventListener('tp:upnext', count); };
  }, []);
  // The count on the tab, for the driver picked; it changes with that driver.
  useEffect(() => { if (ready) upNext.list().catch(() => {}); }, [ready, me?.profile?.id]);
  useEffect(() => { if (usable) addShared(); }, [usable]);

  // The player stays mounted on every page; leaving the player page turns it into a bar.
  useEffect(() => {
    if (!isWatch) dropped.current = null;
    if (!usable) setPlaying(null);
    else if (isWatch && second !== dropped.current && playing !== second) setPlaying(second);
  }, [usable, isWatch, second]);
  // A video opened from a page replaces what played in the bar, with a player of its own: its
  // sound-only or picture choice comes from Settings again.
  if (isWatch && !wasWatch.current && playing && playing !== second) launch.current += 1;
  wasWatch.current = isWatch;
  const current = isWatch ? second : playing;
  const close = () => { dropped.current = current; setPlaying(null); };
  const showBar = usable && !isWatch && !!current;

  useEffect(() => {
    document.documentElement.classList.toggle('phone', phone);
    document.documentElement.classList.toggle('has-mini', showBar);
  }, [phone, showBar]);

  if (me === undefined) return <Loading />;
  if (me === null) return <Login onDone={refresh} />;
  if (me.setup) return <Setup locked={me.setup.locked} onDone={refresh} />;
  if (me.error) return <div class="error">{me.error.message}</div>;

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
    case 'watch': page = null; break;
    default: page = <div class="center muted">ไม่พบหน้านี้</div>;
  }

  const active = '/' + (first || '');
  const changeDriver = () => { setPicked(false); if (me.profiles.length < 2) go('/settings'); };
  // The slots keep their places from page to page, so the player is never mounted again.
  return (
    <>
      {!isWatch && !phone ? (
        <nav class="tabs">
          {TABS.map(([path, label]) => (
            <a key={path} href={`#${path}`} class={active === path ? 'active' : ''}>
              {label}{path === '/queue' && queued > 0 && <span class="count">{queued}</span>}
            </a>
          ))}
          {me.profile && (
            <button class="who" title="เปลี่ยนคนขับ" onClick={changeDriver}>
              <Avatar profile={me.profile} /><span>{me.profile.name}</span>
            </button>
          )}
        </nav>
      ) : null}
      {!isWatch ? <main key={me.profile?.id}>{page}</main> : null}
      {!isWatch && phone ? <PhoneMenu me={me} active={active} queued={queued} onDriver={changeDriver} /> : null}
      {usable && current ? (
        <Player key={`${me.profile?.id}-${launch.current}`} id={current} me={me} full={isWatch} onSelect={setPlaying} onClose={close} />
      ) : null}
      <Toast />
      <AskHost />
    </>
  );
}

render(<App />, document.getElementById('app'));

import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from './api.js';
import { go } from './router.js';
import { ErrorBox, Loading, PagedVideos, VideoGrid, useApi } from './components.jsx';

export function Login({ onDone }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { await api('login', { method: 'POST', body: { password: pw } }); onDone(); }
    catch (x) { setErr(x); }
    setBusy(false);
  };
  return (
    <form class="panel narrow" onSubmit={submit}>
      <h1>TeslaPlay</h1>
      <p class="muted">YouTube ของคุณ จากเซิร์ฟเวอร์ที่บ้าน</p>
      <input type="password" placeholder="รหัสผ่าน" value={pw} onInput={(e) => setPw(e.currentTarget.value)} autofocus />
      <button class="btn primary big" disabled={busy || !pw}>เข้าสู่ระบบ</button>
      <ErrorBox error={err} />
    </form>
  );
}

export function Connect({ me, onDone }) {
  const [dev, setDev] = useState(null);
  const [status, setStatus] = useState('idle');
  const [err, setErr] = useState(null);
  const timer = useRef(null);

  const start = async () => {
    setErr(null); setStatus('starting');
    try {
      const d = await api('google/device', { method: 'POST' });
      setDev(d); setStatus('pending');
    } catch (e) { setErr(e); setStatus('idle'); }
  };

  useEffect(() => {
    if (status !== 'pending' || !dev) return undefined;
    let wait = dev.interval * 1000;
    const tick = async () => {
      try {
        const r = await api('google/poll', { method: 'POST' });
        if (r.status === 'connected') { setStatus('connected'); onDone(); return; }
        if (r.status === 'pending') { wait = (r.interval || dev.interval) * 1000; timer.current = setTimeout(tick, wait); return; }
        setStatus(r.status);
      } catch (e) { setErr(e); setStatus('idle'); }
    };
    timer.current = setTimeout(tick, wait);
    return () => clearTimeout(timer.current);
  }, [status, dev]);

  if (!me.google.configured) {
    return (
      <div class="panel narrow">
        <h1>ยังไม่ได้ตั้งค่า Google</h1>
        <p>ใส่ <code>GOOGLE_CLIENT_ID</code> และ <code>GOOGLE_CLIENT_SECRET</code> ในไฟล์ <code>.env</code> แล้วรีสตาร์ท container (ดู README)</p>
      </div>
    );
  }
  return (
    <div class="panel connect">
      <h1>เชื่อมต่อบัญชี YouTube</h1>
      {status === 'pending' && dev ? (
        <div class="connect-body">
          <div class="qr" dangerouslySetInnerHTML={{ __html: dev.qrSvg }} />
          <div>
            <ol class="steps">
              <li>สแกน QR ด้วยมือถือ หรือเปิด <b>{dev.verificationUrl}</b></li>
              <li>ใส่รหัสนี้
                <div class="code">{dev.userCode}</div>
              </li>
              <li>เลือกบัญชี Google แล้วกด <b>อนุญาต</b></li>
            </ol>
            <p class="muted">หน้านี้จะไปต่อเองเมื่อเสร็จ…</p>
          </div>
        </div>
      ) : (
        <>
          {status === 'expired' && <p class="error">รหัสหมดอายุแล้ว กดเริ่มใหม่</p>}
          {status === 'denied' && <p class="error">ไม่ได้รับอนุญาต กดเริ่มใหม่ได้</p>}
          <p>ล็อกอิน Google บนมือถือของคุณ แอปนี้ขอสิทธิ์แค่ <b>อ่าน</b> ข้อมูล YouTube (subscriptions, playlists, liked) และเก็บ token แบบเข้ารหัสไว้บนเซิร์ฟเวอร์ของคุณเท่านั้น</p>
          <button class="btn primary big" onClick={start} disabled={status === 'starting'}>เริ่มเชื่อมต่อ</button>
        </>
      )}
      <ErrorBox error={err} />
    </div>
  );
}

export function Home() {
  const { loading, data, error } = useApi('home');
  if (loading) return <Loading />;
  return (
    <>
      <ErrorBox error={error} />
      {data?.live?.length > 0 && (<><h2>🔴 กำลังไลฟ์</h2><VideoGrid videos={data.live} /></>)}
      {data && <><h2>ล่าสุดจากช่องที่ติดตาม</h2><VideoGrid videos={data.videos} emptyText="ยังไม่มีวิดีโอใหม่" /></>}
    </>
  );
}

export function Subscriptions() {
  const { loading, data, error } = useApi('subscriptions');
  const [filter, setFilter] = useState('');
  if (loading) return <Loading />;
  const list = (data?.channels || []).filter((c) => c.title.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <ErrorBox error={error} />
      <input class="filter" placeholder="ค้นหาช่อง…" value={filter} onInput={(e) => setFilter(e.currentTarget.value)} />
      <div class="channels">
        {list.map((c) => (
          <a class="channel" key={c.channelId} href={`#/channel/${c.channelId}`}>
            <img src={c.thumb} alt="" loading="lazy" referrerpolicy="no-referrer" />
            <span>{c.title}</span>
          </a>
        ))}
      </div>
    </>
  );
}

export function Channel({ id }) {
  const [title, setTitle] = useState('');
  return (
    <>
      <h2>{title || 'ช่อง'}</h2>
      <PagedVideos path={`channel/${id}`} header={(d) => setTitle(d.channel?.title || '')} />
    </>
  );
}

export function Playlists() {
  const { loading, data, error } = useApi('playlists');
  if (loading) return <Loading />;
  return (
    <>
      <ErrorBox error={error} />
      <div class="grid">
        <a class="card" href="#/liked">
          <div class="thumb liked">👍</div>
          <div class="title">วิดีโอที่ชอบ</div>
        </a>
        {(data?.playlists || []).map((p) => (
          <a class="card" key={p.id} href={`#/playlist/${p.id}`}>
            <div class="thumb"><img src={p.thumb} alt="" loading="lazy" referrerpolicy="no-referrer" /><span class="badge">{p.count} คลิป</span></div>
            <div class="title">{p.title}</div>
          </a>
        ))}
      </div>
      <p class="muted small">หมายเหตุ: YouTube API ไม่ให้เข้าถึง “ดูภายหลัง” และประวัติการดู</p>
    </>
  );
}

export const Playlist = ({ id }) => <PagedVideos path={`playlist/${id}`} emptyText="เพลย์ลิสต์ว่าง" />;
export const Liked = () => (<><h2>วิดีโอที่ชอบ</h2><PagedVideos path="liked" /></>);

export function Search({ q }) {
  const [text, setText] = useState(q || '');
  const { loading, data, error } = useApi(q ? `search?q=${encodeURIComponent(q)}` : null, [q]);
  const submit = (e) => { e.preventDefault(); if (text.trim()) go(`/search?q=${encodeURIComponent(text.trim())}`); };
  return (
    <>
      <form class="searchbar" onSubmit={submit}>
        <input placeholder="ค้นหาใน YouTube" value={text} onInput={(e) => setText(e.currentTarget.value)} />
        <button class="btn primary">ค้นหา</button>
      </form>
      <p class="muted small">การค้นหาใช้โควตา API มาก (100 หน่วย/ครั้ง จาก 10,000 ต่อวัน) ผลลัพธ์จะถูกเก็บไว้ 1 ชั่วโมง</p>
      {q && (loading ? <Loading /> : <><ErrorBox error={error} />{data && <VideoGrid videos={data.videos} emptyText="ไม่พบผลลัพธ์" />}</>)}
    </>
  );
}

export function Settings({ me, onChange }) {
  const signOut = async () => {
    if (!confirm('ยกเลิกการเชื่อมต่อบัญชี Google? (token จะถูกเพิกถอนและลบออก)')) return;
    await api('google/signout', { method: 'POST' });
    onChange();
  };
  const logout = async () => { await api('logout', { method: 'POST' }); onChange(); };
  const pct = Math.round((me.quota.used / me.quota.limit) * 100);
  return (
    <div class="panel narrow">
      <h1>ตั้งค่า</h1>
      <p>บัญชี Google: {me.google.connected ? 'เชื่อมต่อแล้ว ✅' : 'ยังไม่เชื่อมต่อ'}</p>
      <p>โควตา YouTube API วันนี้: {me.quota.used.toLocaleString()} / {me.quota.limit.toLocaleString()} ({pct}%)</p>
      <div class="meter"><div style={{ width: `${Math.min(100, pct)}%` }} /></div>
      <p>โหมดเสียงอย่างเดียวขณะรถวิ่ง: {me.audioEnabled ? 'เปิด' : 'ปิด'}</p>
      {me.google.connected
        ? <button class="btn big" onClick={signOut}>ยกเลิกการเชื่อมต่อ Google</button>
        : <button class="btn primary big" onClick={() => go('/connect')}>เชื่อมต่อ Google</button>}
      <button class="btn big" onClick={logout}>ออกจากระบบแอป</button>
    </div>
  );
}

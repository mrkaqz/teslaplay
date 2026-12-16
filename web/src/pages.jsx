import { useEffect, useRef, useState } from 'preact/hooks';
import { api, setQueue, upNext } from './api.js';
import { go } from './router.js';
import { clientLog } from './log.js';
import { ErrorBox, Loading, PagedVideos, PinPad, VideoGrid, ask, mmss, useApi } from './components.jsx';
import { getOverride, setOverride, useDevice } from './device.js';
import { Icon } from './icons.jsx';
import { duration } from './format.js';

// How long until the lock ends, in words: 4:59, or 6 วัน 23 ชม. for a ban.
const waitText = (sec) => {
  if (sec >= 86400) return `${Math.floor(sec / 86400)} วัน ${Math.floor((sec % 86400) / 3600)} ชม.`;
  if (sec >= 3600) return `${Math.floor(sec / 3600)} ชม. ${Math.floor((sec % 3600) / 60)} นาที`;
  return mmss(sec);
};

export function Login({ onDone }) {
  const [length, setLength] = useState(null); // the PIN's length: it is sent as soon as it is typed
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);
  const [lock, setLock] = useState(null); // { until, banned } after too many wrong PINs
  const [, tick] = useState(0);
  useEffect(() => { api('setup').then((d) => setLength(d.pinLength || 0), () => setLength(0)); }, []);
  const left = lock ? Math.ceil((lock.until - Date.now()) / 1000) : 0;
  useEffect(() => {
    if (left <= 0) return undefined;
    const t = setTimeout(() => tick((n) => n + 1), 1000);
    return () => clearTimeout(t);
  });

  const send = async (pin) => {
    setBusy(true); setMsg('');
    try {
      await api('login', { method: 'POST', body: { password: pin } });
      onDone();
      return;
    } catch (x) {
      setShake((n) => n + 1);
      if (x.status === 429 && x.data?.retryAfter) setLock({ until: Date.now() + x.data.retryAfter * 1000, banned: x.data.banned });
      else if (x.status === 401) setMsg(x.data?.triesLeft ? `PIN ไม่ถูกต้อง (ผิดอีก ${x.data.triesLeft} ครั้งจะต้องรอ 5 นาที)` : 'PIN ไม่ถูกต้อง');
      else setMsg(x.message);
    }
    setBusy(false);
  };

  if (length === null) return <Loading />;
  const locked = left > 0;
  return (
    <div class="panel narrow login">
      <h1>TeslaPlay</h1>
      <p class="muted">ใส่ PIN เพื่อเข้าใช้งาน</p>
      <PinPad length={length} onComplete={send} disabled={busy || locked} shake={shake} />
      {locked
        ? <p class="error">{lock.banned
          ? `ถูกระงับเพราะใส่ PIN ผิดเกิน 10 ครั้ง ลองใหม่ได้ในอีก ${waitText(left)}`
          : `ใส่ PIN ผิดหลายครั้ง ลองใหม่ได้ในอีก ${waitText(left)}`}</p>
        : msg && <p class="error">{msg}</p>}
    </div>
  );
}

const Ext = ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>;

const GoogleHelp = ({ open }) => (
  <details class="help" open={open}>
    <summary>วิธีขอ Google Client ID และ Client secret (ฟรี ประมาณ 5 นาที)</summary>
    <p>แนะนำให้ทำบนคอมพิวเตอร์หรือมือถือ (ไม่ใช่จอรถ) โดยล็อกอินบัญชี Google ของคุณ</p>
    <ol>
      <li><b>สร้างโปรเจกต์</b>: เปิด <Ext href="https://console.cloud.google.com/projectcreate">console.cloud.google.com/projectcreate</Ext> ตั้งชื่ออะไรก็ได้ เช่น TeslaPlay แล้วกด <b>Create</b> จากนั้นตรวจว่าแถบบนสุดเลือกโปรเจกต์นี้อยู่</li>
      <li><b>เปิด API</b>: ไปที่ <Ext href="https://console.cloud.google.com/apis/library/youtube.googleapis.com">YouTube Data API v3</Ext> แล้วกด <b>Enable</b></li>
      <li><b>ตั้งค่าหน้าขออนุญาต</b>: ไปที่ <Ext href="https://console.cloud.google.com/auth/overview">Google Auth Platform</Ext> กด <b>Get started</b> ใส่ชื่อแอปและอีเมลของคุณ เลือก Audience เป็น <b>External</b> แล้วกด <b>Create</b></li>
      <li><b>เพิ่มตัวเองเป็นผู้ทดสอบ</b>: ที่หน้า <Ext href="https://console.cloud.google.com/auth/audience">Audience</Ext> ใต้ Test users กด <b>Add users</b> แล้วใส่อีเมล Google ของ<b>คนขับทุกคน</b>ที่จะใช้แอป (เพิ่มทีหลังได้)</li>
      <li><b>สร้าง Client</b>: ที่หน้า <Ext href="https://console.cloud.google.com/auth/clients">Clients</Ext> กด <b>Create client</b> เลือก Application type เป็น <b>TVs and Limited Input devices</b> (ต้องเป็นชนิดนี้เท่านั้น) แล้วกด <b>Create</b></li>
      <li><b>คัดลอก Client ID และ Client secret</b> มาวางในช่องของ TeslaPlay ให้คัดลอกทันที เพราะ Google อาจไม่แสดง secret ซ้ำ (ถ้าหายให้สร้าง secret ใหม่)</li>
      <li>บันทึกแล้วกด <b>เริ่มเชื่อมต่อ</b> สแกน QR ด้วยมือถือ หากเห็นคำเตือน “Google hasn't verified this app” ให้กด <b>Continue</b> (เป็นแอปของคุณเอง)</li>
    </ol>
    <p class="muted small">ถ้าแอปยังอยู่สถานะ <b>Testing</b> การเชื่อมต่อจะหมดอายุทุก 7 วัน ถ้าไม่อยากเชื่อมต่อใหม่บ่อย ให้กด <b>Publish app</b> ที่หน้า Audience (ใช้คนเดียวไม่ต้องส่งให้ Google ตรวจ)</p>
  </details>
);

export function Setup({ locked, onDone }) {
  const [f, setF] = useState({ googleClientId: '', googleClientSecret: '' });
  const [first, setFirst] = useState(''); // the PIN typed once, waiting to be typed again
  const [pin, setPin] = useState(''); // the PIN once typed twice the same
  const [shake, setShake] = useState(0);
  const [clear, setClear] = useState(0);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const bind = (k) => ({ value: f[k], onInput: (e) => setF({ ...f, [k]: e.currentTarget.value }) });
  const typed = (p) => {
    setErr(null);
    if (!first) { setFirst(p); setClear((n) => n + 1); return; }
    if (p !== first) { setFirst(''); setShake((n) => n + 1); setErr(new Error('PIN สองครั้งไม่ตรงกัน เริ่มใหม่อีกครั้ง')); return; }
    setPin(p);
  };
  const submit = async (e) => {
    e.preventDefault();
    if (!pin) return;
    setBusy(true); setErr(null);
    try { await api('setup', { method: 'POST', body: { password: pin, ...f } }); onDone(); }
    catch (x) { setErr(x); setBusy(false); }
  };
  return (
    <form class="panel narrow" onSubmit={submit}>
      <h1>ตั้งค่า TeslaPlay ครั้งแรก</h1>
      <h2>PIN เข้าแอป</h2>
      {pin ? (
        <p>✓ ตั้ง PIN {pin.length} หลักแล้ว <button type="button" class="btn" onClick={() => { setPin(''); setFirst(''); }}>เปลี่ยน</button></p>
      ) : (
        <>
          <p class="muted">{first ? 'ใส่ PIN เดิมอีกครั้งเพื่อยืนยัน' : 'ตั้ง PIN ตัวเลข 4–10 หลัก (แนะนำ 6 หลักขึ้นไป) แล้วกด ✓'}</p>
          <PinPad onComplete={typed} shake={shake} clear={clear} />
        </>
      )}
      <p class="muted">Google OAuth client (เว้นว่างไว้ก่อน แล้วใส่ทีหลังในหน้าตั้งค่าได้)</p>
      {!locked.googleClientId && <label>Client ID<input autocomplete="off" {...bind('googleClientId')} /></label>}
      {!locked.googleClientSecret && <label>Client secret<input type="password" autocomplete="off" {...bind('googleClientSecret')} /></label>}
      {!(locked.googleClientId && locked.googleClientSecret) && <GoogleHelp open />}
      <button class="btn primary big" disabled={busy || !pin}>บันทึก</button>
      <ErrorBox error={err} />
    </form>
  );
}

// A PIN typed in a form: digits only, the phone or car shows a number keypad.
const pinField = { type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 10 };

// About how much one hour of video takes at each height.
const BUFFERS = [[30, '30 วิ'], [60, '1 นาที'], [120, '2 นาที'], [180, '3 นาที']];
const QUALITIES = [[720, 'ชัดสุด ~1 GB/ชม.'], [480, '~0.5 GB/ชม.'], [360, 'ประหยัดเน็ต ~0.3 GB/ชม.']];

function SettingsForm({ onChange }) {
  const [s, setS] = useState(null);
  const [f, setF] = useState({});
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { api('settings').then(setS, setErr); }, []);
  if (!s) return <ErrorBox error={err} />;

  const bind = (k) => ({ value: f[k] || '', onInput: (e) => setF({ ...f, [k]: e.currentTarget.value }) });
  const save = async (body) => {
    setErr(null); setMsg(null);
    try {
      setS(await api('settings', { method: 'POST', body }));
      setF({}); setMsg('บันทึกแล้ว ✅'); onChange();
    } catch (e) { setErr(e); }
  };
  const submit = (body) => (e) => { e.preventDefault(); save(body()); };
  const toggle = (k, label) => (
    <label class="check">
      <input type="checkbox" checked={s[k]} disabled={s.locked[k]} onChange={(e) => save({ [k]: e.currentTarget.checked })} />
      {label}{s.locked[k] && <span class="muted small"> (กำหนดใน .env)</span>}
    </label>
  );

  return (
    <>
      {toggle('audioEnabled', 'โหมดเสียงอย่างเดียว')}
      {toggle('videoStreamEnabled', 'ตัวเล่นแบบ canvas (yt-dlp)')}
      {s.videoStreamEnabled && (
        <>
          <h2>ความละเอียดวิดีโอ</h2>
          <div class="choice">
            {QUALITIES.map(([height, label]) => (
              <button type="button" key={height} class={`btn ${s.videoQuality === height ? 'primary' : ''}`} onClick={() => save({ videoQuality: height })}>
                {height}p<span class="small">{label}</span>
              </button>
            ))}
          </div>
          <p class="muted small">ใช้กับตัวเล่นแบบ canvas ทุกคนขับ ถ้าเน็ตในรถหรือที่บ้านช้า ให้เลือกต่ำลง คลิปจะโหลดเร็วขึ้นและกระตุกน้อยลง (มีผลกับคลิปที่เปิดครั้งถัดไป) ไลฟ์ที่เล่นผ่าน YouTube ปรับความละเอียดเอง</p>
          <h2>โหลดล่วงหน้า (บัฟเฟอร์)</h2>
          <div class="choice">
            {BUFFERS.map(([sec, label]) => (
              <button type="button" key={sec} class={`btn ${(s.bufferSec || 60) === sec ? 'primary' : ''}`} onClick={() => save({ bufferSec: sec })}>{label}</button>
            ))}
          </div>
          <p class="muted small">ตัวเล่นแบบ canvas จะโหลดวิดีโอเก็บไว้ล่วงหน้าเท่านี้ ถ้าสัญญาณหลุดจะเล่นต่อจากที่โหลดไว้และเชื่อมต่อใหม่เองโดยไม่หยุด ยิ่งนานยิ่งทนสัญญาณหลุดได้นาน แต่ใช้หน่วยความจำของรถมากขึ้น (720p ประมาณ 15 MB ต่อนาที) มีผลกับคลิปที่เปิดครั้งถัดไป</p>
        </>
      )}

      <h2>Google OAuth client</h2>
      {s.locked.googleClientId && s.locked.googleClientSecret ? <p class="muted">กำหนดใน .env</p> : (
        <form onSubmit={submit(() => ({ googleClientId: f.googleClientId, googleClientSecret: f.googleClientSecret }))}>
          <label>Client ID
            <input autocomplete="off" placeholder={s.googleClientId} disabled={s.locked.googleClientId} {...bind('googleClientId')} />
          </label>
          <label>Client secret
            <input type="password" autocomplete="off" placeholder={s.googleClientSecretSet ? 'ตั้งค่าแล้ว (เว้นว่าง = ไม่เปลี่ยน)' : ''} disabled={s.locked.googleClientSecret} {...bind('googleClientSecret')} />
          </label>
          <p class="muted small">ถ้าเปลี่ยน Client ID ต้องเชื่อมต่อ Google ใหม่</p>
          <GoogleHelp />
          <button class="btn big" disabled={!f.googleClientId && !f.googleClientSecret}>บันทึก Google client</button>
        </form>
      )}

      {!s.locked.password && (
        <form onSubmit={submit(() => ({ currentPassword: f.currentPassword, newPassword: f.newPassword }))}>
          <h2>เปลี่ยน PIN</h2>
          <label>PIN เดิม<input {...pinField} autocomplete="current-password" {...bind('currentPassword')} /></label>
          <label>PIN ใหม่ (ตัวเลข 4–10 หลัก แนะนำ 6 หลักขึ้นไป)<input {...pinField} autocomplete="new-password" {...bind('newPassword')} /></label>
          <button class="btn big" disabled={!f.currentPassword || !/^\d{4,10}$/.test(f.newPassword || '')}>เปลี่ยน PIN</button>
        </form>
      )}
      {msg && <p>{msg}</p>}
      <ErrorBox error={err} />
    </>
  );
}

function DebugLog() {
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState(null);
  const box = useRef(null);
  const load = async () => {
    setErr(null); setMsg('');
    try {
      const d = await api('debug');
      setText(`${d.text}\n\n--- browser ---\n${clientLog()}`);
    } catch (e) { setErr(e); }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // No clipboard API over plain HTTP on the LAN.
      box.current.select();
      if (!document.execCommand('copy')) { setMsg('คัดลอกไม่ได้ ให้เลือกข้อความแล้วคัดลอกเอง'); return; }
    }
    setMsg('คัดลอกแล้ว ✅');
  };
  return (
    <>
      <h2>Debug log</h2>
      <p class="muted small">บันทึกการทำงานล่าสุดสำหรับหาสาเหตุปัญหา (ตัด URL ของวิดีโอและ IP ออกแล้ว หายเมื่อรีสตาร์ต)</p>
      <button class="btn big" onClick={load}>{text ? 'โหลดใหม่' : 'แสดง log'}</button>
      {text && (
        <>
          <textarea ref={box} class="logbox" readonly value={text} />
          <button class="btn primary big" onClick={copy}>คัดลอก log</button>
          {msg && <p>{msg}</p>}
        </>
      )}
      <ErrorBox error={err} />
    </>
  );
}

export const Avatar = ({ profile }) => (profile?.thumb
  ? <img class="avatar" src={profile.thumb} alt="" referrerpolicy="no-referrer" />
  : <span class="avatar">{(profile?.name || '?').slice(0, 1)}</span>);

export async function pickProfile(id) {
  await api(`profiles/${id}/select`, { method: 'POST' });
  setQueue([]); // the queue holds the previous driver's videos
}

export function Profiles({ me, onPick, onAdd }) {
  const [err, setErr] = useState(null);
  const pick = (id) => pickProfile(id).then(onPick, setErr);
  return (
    <div class="panel drivers">
      <h1>ใครกำลังขับ?</h1>
      <div class="driver-grid">
        {me.profiles.map((p) => (
          <button class="driver" key={p.id} onClick={() => pick(p.id)}>
            <Avatar profile={p} />
            <span>{p.name}</span>
          </button>
        ))}
        <button class="driver" onClick={onAdd}><span class="avatar">+</span><span>เพิ่มคนขับ</span></button>
      </div>
      <ErrorBox error={err} />
    </div>
  );
}

function DriverList({ me, onChange }) {
  const [editing, setEditing] = useState(null); // { id, name }
  const [err, setErr] = useState(null);
  const run = async (action) => {
    setErr(null);
    try { await action(); setEditing(null); onChange(); } catch (e) { setErr(e); }
  };
  const rename = (e) => {
    e.preventDefault();
    run(() => api(`profiles/${editing.id}`, { method: 'PATCH', body: { name: editing.name } }));
  };
  const remove = async (p) => {
    if (!await ask(`ลบ “${p.name}” ออกจากแอป? (การเชื่อมต่อ Google ของคนนี้จะถูกเพิกถอน)`, 'ลบ')) return;
    run(() => api(`profiles/${p.id}`, { method: 'DELETE' }));
  };
  return (
    <>
      <h2>คนขับ</h2>
      {me.profiles.map((p) => (
        <div class="driver-row" key={p.id}>
          <Avatar profile={p} />
          {editing?.id === p.id ? (
            <form onSubmit={rename}>
              <input value={editing.name} maxLength={40} onInput={(e) => setEditing({ id: p.id, name: e.currentTarget.value })} autofocus />
              <button class="btn" disabled={!editing.name.trim()}>บันทึก</button>
            </form>
          ) : (
            <>
              <span class="driver-name">{p.name}{p.id === me.profile?.id && ' ✓'}{!p.connected && <span class="muted small"> (ต้องเชื่อมต่อใหม่)</span>}</span>
              <button class="btn" onClick={() => setEditing({ id: p.id, name: p.name })}>เปลี่ยนชื่อ</button>
              <button class="btn" onClick={() => go(`/connect/${p.id}`)}>เชื่อมต่อใหม่</button>
              <button class="btn" onClick={() => remove(p)}>ลบ</button>
            </>
          )}
        </div>
      ))}
      <button class="btn big" onClick={() => go('/connect/new')}>เพิ่มคนขับ</button>
      <ErrorBox error={err} />
    </>
  );
}

function AutoplaySettings({ me, onChange }) {
  const [err, setErr] = useState(null);
  const { profile } = me;
  if (!profile) return null;
  const set = async (field, value) => {
    setErr(null);
    try { await api(`profiles/${profile.id}`, { method: 'PATCH', body: { [field]: value } }); onChange(); } catch (e) { setErr(e); }
  };
  const box = (field, label) => (
    <label class="check">
      <input type="checkbox" checked={profile[field]} onChange={(e) => set(field, e.currentTarget.checked)} />
      {label}
    </label>
  );
  const mode = profile.startMode || 'video';
  return (
    <>
      {me.audioEnabled && (
        <>
          <h2>เปิดคลิปเป็น ({profile.name})</h2>
          <div class="choice">
            {[['video', 'video', 'วิดีโอ'], ['audio', 'headphones', 'เสียงอย่างเดียว']].map(([value, icon, label]) => (
              <button type="button" key={value} class={`btn ${mode === value ? 'primary' : ''}`} onClick={() => set('startMode', value)}><Icon name={icon} /> {label}</button>
            ))}
          </div>
          <p class="muted small">สลับระหว่างดูได้เสมอด้วยปุ่มวิดีโอ/เสียงในหน้าเล่น และจะเล่นต่อจากจุดเดิม ไลฟ์สดเล่นที่ปัจจุบันเสมอ (เลื่อนย้อนไม่ได้) ทั้งแบบวิดีโอและเสียงอย่างเดียว</p>
        </>
      )}
      <h2>เมื่อเล่นจบ ({profile.name})</h2>
      {box('autoplayVideo', 'วิดีโอ: เล่นรายการถัดไปต่อ')}
      {me.audioEnabled && box('autoplayAudio', 'เสียงอย่างเดียว: เล่นรายการถัดไปต่อ')}
      <p class="muted small">ไม่ติ๊ก = กลับหน้าแรกเมื่อเล่นจบ</p>
      <ErrorBox error={err} />
    </>
  );
}

// Which screen this device is: the phone fills the queue (a tap adds, ▶ plays), the car plays.
// Chosen by the browser by default; kept on this device only.
function DeviceSetting() {
  const device = useDevice();
  const chosen = getOverride();
  return (
    <>
      <h2>หน้าจอนี้</h2>
      <div class="choice">
        {[['auto', 'อัตโนมัติ'], ['phone', 'มือถือ'], ['car', 'รถ/แท็บเล็ต']].map(([value, label]) => (
          <button type="button" key={value} class={`btn ${chosen === value ? 'primary' : ''}`} onClick={() => setOverride(value)}>{label}</button>
        ))}
      </div>
      <p class="muted small">เครื่องนี้ตอนนี้: {device === 'phone' ? 'มือถือ' : 'รถ/แท็บเล็ต'} · มือถือ: แตะวิดีโอ = เพิ่มในคิว (มีปุ่มเล่นแยกไว้เล่นบนมือถือ) และเมนูอยู่ด้านล่าง · รถ: แตะ = เล่นเลย</p>
    </>
  );
}

// "profile": a driver's id, "new" for another driver, or nothing for the current one.
export function Connect({ me, profile, onDone, onCancel }) {
  const [dev, setDev] = useState(null);
  const [status, setStatus] = useState('idle');
  const [err, setErr] = useState(null);
  const timer = useRef(null);

  const start = async () => {
    setErr(null); setStatus('starting');
    try {
      const d = await api('google/device', { method: 'POST', body: { profile } });
      setDev(d); setStatus('pending');
    } catch (e) { setErr(e); setStatus('idle'); }
  };

  useEffect(() => {
    if (status !== 'pending' || !dev) return undefined;
    let wait = dev.interval * 1000;
    const tick = async () => {
      try {
        const r = await api('google/poll', { method: 'POST', body: { profile: dev.profile } });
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
        <p>ใส่ Google Client ID และ Client secret ในหน้าตั้งค่าก่อน</p>
        <button class="btn primary big" onClick={() => go('/settings')}>ไปหน้าตั้งค่า</button>
      </div>
    );
  }
  return (
    <div class="panel connect">
      <h1>{profile === 'new' ? 'เพิ่มคนขับ: ' : ''}เชื่อมต่อบัญชี YouTube</h1>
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
      {onCancel && <button class="btn big" onClick={onCancel}>ยกเลิก</button>}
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
      {data && <><h2>แนะนำสำหรับคุณ</h2><VideoGrid videos={data.videos} emptyText="ยังไม่มีวิดีโอใหม่" /></>}
      {data?.shorts?.length > 0 && (<><h2>Shorts</h2><VideoGrid videos={data.shorts} shorts /></>)}
    </>
  );
}

// The shared queue: paste a YouTube link (on the phone too), reorder, remove, play.
export function Queue() {
  const [videos, setVideos] = useState(null);
  const [link, setLink] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const input = useRef(null);

  useEffect(() => {
    const on = (e) => setVideos(e.detail);
    addEventListener('tp:upnext', on);
    // A link pasted on another device shows up here within a few seconds.
    const load = () => upNext.list().then(() => setError(null), setError);
    load();
    const timer = setInterval(load, 5000);
    return () => { removeEventListener('tp:upnext', on); clearInterval(timer); };
  }, []);

  const add = async (text = link) => {
    if (!text.trim() || busy) return;
    setBusy(true); setMsg('');
    try {
      const before = videos?.length || 0;
      const after = await upNext.add(text.trim());
      setLink('');
      setMsg(after.length > before ? 'เพิ่มในคิวแล้ว' : 'วิดีโอนี้อยู่ในคิวแล้ว');
    } catch (e) {
      setMsg(e.status === 400 && /link/.test(e.message) ? 'ลิงก์นี้ไม่ใช่วิดีโอ YouTube' : e.status === 404 ? 'ไม่พบวิดีโอนี้' : e.message);
    }
    setBusy(false);
  };
  // Reads the link the driver copied. Browsers may refuse (iPhone asks first, plain http never
  // allows it): then the box is ready for a paste by hand.
  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text?.trim()) { add(text); return; }
      setMsg('ยังไม่ได้คัดลอกลิงก์ ไปคัดลอกลิงก์วิดีโอใน YouTube ก่อน');
    } catch {
      input.current?.focus();
      setMsg('เบราว์เซอร์ไม่ให้อ่านคลิปบอร์ด กดค้างที่ช่องด้านบนแล้วเลือก “วาง”');
    }
  };
  const act = (p) => p.catch((e) => { setMsg(e.message); upNext.list().catch(() => {}); });
  const clear = async () => { if (await ask('ล้างคิวทั้งหมด?', 'ล้างคิว')) act(upNext.clear()); };
  const move = (i, by) => {
    const ids = videos.map((v) => v.id);
    [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
    act(upNext.reorder(ids));
  };
  const play = (i) => { setQueue(videos); go(`/watch/${videos[i].id}`); };

  return (
    <>
      <h2>คิว</h2>
      <div class="searchbar queue-paste">
        <input
          ref={input} type="url" inputmode="url" placeholder="วางลิงก์ YouTube" value={link}
          onInput={(e) => setLink(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
          onPaste={(e) => { const t = e.clipboardData?.getData('text'); if (t) { e.preventDefault(); add(t); } }}
        />
        <button class="btn primary" onClick={() => add()} disabled={busy || !link.trim()}>เพิ่ม</button>
        <button class="btn" onClick={paste} disabled={busy}>วางลิงก์</button>
      </div>
      {msg && <p class="muted">{msg}</p>}
      <ErrorBox error={error} />
      {videos === null ? <Loading /> : videos.length === 0 ? (
        <div class="center muted">คิวว่าง · วางลิงก์ด้านบน หรือกด “+ คิว” ที่วิดีโอ<br />เมื่อคิวว่าง จะเล่นต่อตามรายการที่เปิดมา</div>
      ) : (
        <>
          <div class="queue-actions">
            <button class="btn primary" onClick={() => play(0)}><Icon name="play" /> เล่นคิว</button>
            <button class="btn" onClick={clear}>ล้างคิว</button>
          </div>
          <ol class="queue-list">
            {videos.map((v, i) => (
              <li key={v.id}>
                <button class="queue-video" onClick={() => play(i)}>
                  <span class="thumb"><img src={v.thumb} alt="" loading="lazy" referrerpolicy="no-referrer" />
                    {v.live ? <span class="badge live">LIVE</span> : v.duration ? <span class="badge">{duration(v.duration)}</span> : null}
                  </span>
                  <span class="queue-text"><span class="title">{v.title || v.id}</span><span class="meta">{v.channelTitle}</span></span>
                </button>
                <div class="queue-tools">
                  <button class="btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label="เลื่อนขึ้น" title="เลื่อนขึ้น"><Icon name="up" /></button>
                  <button class="btn" disabled={i === videos.length - 1} onClick={() => move(i, 1)} aria-label="เลื่อนลง" title="เลื่อนลง"><Icon name="down" /></button>
                  <button class="btn" onClick={() => act(upNext.remove(v.id))} aria-label="เอาออกจากคิว" title="เอาออก"><Icon name="close" /></button>
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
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
  const logout = async () => { await api('logout', { method: 'POST' }); onChange(); };
  const pct = Math.round((me.quota.used / me.quota.limit) * 100);
  return (
    <div class="panel narrow">
      <h1>ตั้งค่า</h1>
      <DriverList me={me} onChange={onChange} />
      <AutoplaySettings me={me} onChange={onChange} />
      <DeviceSetting />
      <SettingsForm onChange={onChange} />
      <details class="advanced">
        <summary>ขั้นสูง</summary>
        <p>โควตา YouTube API วันนี้: {me.quota.used.toLocaleString()} / {me.quota.limit.toLocaleString()} ({pct}%)</p>
        <div class="meter"><div style={{ width: `${Math.min(100, pct)}%` }} /></div>
        <DebugLog />
      </details>
      <button class="btn big" onClick={logout}>ออกจากระบบแอป</button>
    </div>
  );
}

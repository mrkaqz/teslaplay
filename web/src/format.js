export function duration(sec) {
  if (!sec) return '';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

export function ago(iso) {
  if (!iso) return '';
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))} นาทีที่แล้ว`;
  if (d < 86400) return `${Math.round(d / 3600)} ชั่วโมงที่แล้ว`;
  if (d < 86400 * 30) return `${Math.round(d / 86400)} วันที่แล้ว`;
  if (d < 86400 * 365) return `${Math.round(d / (86400 * 30))} เดือนที่แล้ว`;
  return `${Math.round(d / (86400 * 365))} ปีที่แล้ว`;
}

// Bangkok time, whatever timezone this runs in: 2026-12-15 20:26:31.123 +07. Thailand has no
// daylight saving, so it is always 7 hours ahead of UTC.
export const bangkokTime = (ms = Date.now()) => `${new Date(ms + 7 * 3600_000).toISOString().slice(0, -1).replace('T', ' ')} +07`;

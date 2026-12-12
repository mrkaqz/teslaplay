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

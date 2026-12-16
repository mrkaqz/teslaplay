export class ApiError extends Error {
  constructor(message, status, data = {}) { super(message); this.status = status; this.data = data; }
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api/${path}`, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== 'login') window.dispatchEvent(new Event('tp:unauthorized'));
    throw new ApiError(data.error || `HTTP ${res.status}`, res.status, data);
  }
  return data;
}

// Queue of videos for "next" in the player.
let queue = [];
export const setQueue = (videos) => { queue = videos.map((v) => ({ id: v.id, title: v.title, channelTitle: v.channelTitle, thumb: v.thumb, live: v.live })); };
export const getQueue = () => queue;

// The shared queue (คิว): videos to play next, kept on the server so the phone and the car see
// the same one. Every change tells the page with a 'tp:upnext' event carrying the new list.
let shared = []; // the last queue the server sent: every card shows the truth from this
const told = (d) => { shared = d.videos; window.dispatchEvent(new CustomEvent('tp:upnext', { detail: d.videos })); return d.videos; };
export const getShared = () => shared;
export const upNext = {
  list: () => api('queue').then(told),
  add: (url) => api('queue', { method: 'POST', body: { url } }).then(told),
  remove: (id) => api(`queue/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(told),
  reorder: (ids) => api('queue', { method: 'PUT', body: { ids } }).then(told),
  clear: () => api('queue', { method: 'DELETE' }).then(told),
};

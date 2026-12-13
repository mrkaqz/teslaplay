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

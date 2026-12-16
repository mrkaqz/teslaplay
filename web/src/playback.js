// What plays after a video, and who leaves the shared queue. Pure, so it can be tested.

// The queue (คิว) comes first, then the list the video was opened from, then nothing.
// "queue" is the shared queue, "list" the videos of the page the video was opened from.
// A video that is itself in the queue (a phone doesn't remove what it plays) moves on to the one
// after it; otherwise the first queued video plays next.
export function chooseNext({ id, queue = [], list = [] }) {
  const q = queue.findIndex((v) => v.id === id);
  const queued = q >= 0 ? queue[q + 1] : queue[0];
  if (queued) return { video: queued, from: 'queue' };
  const l = list.findIndex((v) => v.id === id);
  const listed = l >= 0 ? list[l + 1] : null;
  return listed ? { video: listed, from: 'list' } : { video: null, from: null };
}

// What to do when a video ends: play on, or stop. A queued video always plays; the next one in
// the list only if the driver asked for that in Settings.
export const afterEnd = (next, goOn) => (next.video && (next.from === 'queue' || goOn) ? next.video : null);

// The car takes a video off the queue when it starts playing it; a phone never does, since it
// only plays for itself and the queue belongs to the car.
export const leavesQueue = ({ id, queue = [], phone }) => !phone && queue.some((v) => v.id === id);

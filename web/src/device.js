// Which kind of screen this is: the car's browser plays, the phone fills the queue.
import { useEffect, useState } from 'preact/hooks';

const KEY = 'tp:device';
const CHANGED = 'tp:device';

// "phone" | "car" from the browser alone. The car browser says Tesla; a phone says Mobile or is
// a touch screen whose short side is under 600 px. A tablet or a laptop counts as the car.
export function detectDevice({ userAgent = '', maxTouchPoints = 0, width = 0, height = 0 } = {}) {
  if (/Tesla|QtCarBrowser/i.test(userAgent)) return 'car';
  if (/iPhone|iPod|Android.+Mobile|Windows Phone|Mobile.+Safari/i.test(userAgent)) return 'phone';
  const short = Math.min(width, height);
  if (maxTouchPoints > 0 && short > 0 && short < 600) return 'phone';
  return 'car';
}

// A device the driver set by hand wins over what the browser says.
export const resolveDevice = (override, detected) => (override === 'phone' || override === 'car' ? override : detected);

const detectHere = () => detectDevice({
  userAgent: navigator.userAgent,
  maxTouchPoints: navigator.maxTouchPoints || 0,
  width: window.screen?.width || innerWidth,
  height: window.screen?.height || innerHeight,
});

export function getOverride() {
  try { return localStorage.getItem(KEY) || 'auto'; } catch { return 'auto'; }
}

export function setOverride(value) {
  try { if (value === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, value); } catch { /* private window */ }
  dispatchEvent(new Event(CHANGED));
}

export const currentDevice = () => resolveDevice(getOverride(), detectHere());
export const isPhone = () => currentDevice() === 'phone';

// "phone" or "car", kept up to date when the driver changes the setting or turns the screen.
export function useDevice() {
  const [device, setDevice] = useState(currentDevice);
  useEffect(() => {
    const on = () => setDevice(currentDevice());
    addEventListener(CHANGED, on);
    addEventListener('resize', on);
    return () => { removeEventListener(CHANGED, on); removeEventListener('resize', on); };
  }, []);
  return device;
}

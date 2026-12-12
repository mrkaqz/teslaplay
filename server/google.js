// Google OAuth 2.0 for "TVs and Limited Input devices" (device flow).
// https://developers.google.com/identity/protocols/oauth2/limited-input-device
const DEVICE_URL = 'https://oauth2.googleapis.com/device/code';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
const TOKEN_KEY = 'google_token';

export class GoogleError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

export function createGoogle({ cfg, store, fetch = globalThis.fetch, now = () => Date.now() }) {
  let pending = null; // { deviceCode, interval, expiresAt, nextPollAt }
  let access = null; // { token, exp }

  const form = async (url, params) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
    let body = {};
    try { body = await res.json(); } catch { /* empty body (revoke) */ }
    return { ok: res.ok, status: res.status, body };
  };

  return {
    configured: () => !!(cfg.googleClientId && cfg.googleClientSecret),
    connected: () => !!store.getSecret(TOKEN_KEY)?.refresh_token,

    async startDevice() {
      const r = await form(DEVICE_URL, { client_id: cfg.googleClientId, scope: SCOPE });
      if (!r.ok) throw new GoogleError(`device code request failed: ${r.body.error || r.status}`);
      const b = r.body;
      const interval = Number(b.interval || 5);
      pending = {
        deviceCode: b.device_code,
        interval,
        expiresAt: now() + Number(b.expires_in || 1800) * 1000,
        nextPollAt: now(),
      };
      return {
        userCode: b.user_code,
        verificationUrl: b.verification_url || b.verification_uri,
        interval,
        expiresIn: Number(b.expires_in || 1800),
      };
    },

    // One poll. Returns { status: 'pending' | 'connected' | 'expired' | 'denied' | 'idle', interval? }
    async poll() {
      if (!pending) return { status: this.connected() ? 'connected' : 'idle' };
      if (now() > pending.expiresAt) { pending = null; return { status: 'expired' }; }
      if (now() < pending.nextPollAt) return { status: 'pending', interval: pending.interval };
      const r = await form(TOKEN_URL, {
        client_id: cfg.googleClientId,
        client_secret: cfg.googleClientSecret,
        device_code: pending.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      if (r.ok && r.body.refresh_token) {
        store.setSecret(TOKEN_KEY, { refresh_token: r.body.refresh_token, scope: r.body.scope });
        access = { token: r.body.access_token, exp: now() + (Number(r.body.expires_in || 3600) - 60) * 1000 };
        pending = null;
        return { status: 'connected' };
      }
      const err = r.body.error;
      if (err === 'authorization_pending') {
        pending.nextPollAt = now() + pending.interval * 1000;
        return { status: 'pending', interval: pending.interval };
      }
      if (err === 'slow_down') {
        pending.interval += 5;
        pending.nextPollAt = now() + pending.interval * 1000;
        return { status: 'pending', interval: pending.interval };
      }
      pending = null;
      if (err === 'access_denied') return { status: 'denied' };
      if (err === 'expired_token') return { status: 'expired' };
      throw new GoogleError(`token poll failed: ${err || r.status}`);
    },

    async accessToken() {
      if (access && access.exp > now()) return access.token;
      const saved = store.getSecret(TOKEN_KEY);
      if (!saved?.refresh_token) throw new GoogleError('not connected to Google', 401);
      const r = await form(TOKEN_URL, {
        client_id: cfg.googleClientId,
        client_secret: cfg.googleClientSecret,
        refresh_token: saved.refresh_token,
        grant_type: 'refresh_token',
      });
      if (!r.ok) {
        if (r.body.error === 'invalid_grant') {
          // Revoked by the user in their Google account, or expired.
          store.deleteSecret(TOKEN_KEY);
          throw new GoogleError('Google sign-in expired, connect again', 401);
        }
        throw new GoogleError(`token refresh failed: ${r.body.error || r.status}`);
      }
      access = { token: r.body.access_token, exp: now() + (Number(r.body.expires_in || 3600) - 60) * 1000 };
      return access.token;
    },

    async signOut() {
      const saved = store.getSecret(TOKEN_KEY);
      access = null;
      pending = null;
      store.deleteSecret(TOKEN_KEY);
      store.cacheClear();
      if (saved?.refresh_token) {
        try { await form(REVOKE_URL, { token: saved.refresh_token }); } catch { /* already removed locally */ }
      }
    },
  };
}

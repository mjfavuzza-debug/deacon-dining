// Deacon Plate relay: a Cloudflare Worker that holds the Claude API key so
// people using the public link never need their own key.
//
// Setup (Cloudflare dashboard, no install needed):
//   1. Workers & Pages > Create > Worker > name it "deacon-plate" > Deploy.
//   2. Edit code > replace everything with this file > Deploy.
//   3. Settings > Variables and Secrets > Add > Type "Secret",
//      name ANTHROPIC_API_KEY, value = your Claude key > Deploy.
//   4. For accounts: Settings > Bindings > Add > KV namespace,
//      variable name PROFILES, namespace deacon-plate-profiles > Deploy.
// The key lives only in Cloudflare. Never put it in this file.

const MODEL = 'claude-haiku-5-5';
// Room for Claude to think through a harder request (like planning a meal after a workout)
// and still write its answer. Haiku output costs $0.50 per million tokens, so this is cheap.
const MAX_OUTPUT_TOKENS = 4000;
const MAX_SYSTEM_CHARS = 60000; // the full menu prompt is about 30,000 characters
const MAX_TURN_CHARS = 2000;
const MAX_TURNS = 12;
const PER_VISITOR_PER_HOUR = 40;
const MAX_CALENDAR_BYTES = 4 * 1024 * 1024;

// Accounts. The client ID is public (it is in the page too), so it can live here.
const GOOGLE_CLIENT_ID = '';
const SESSION_DAYS = 30;
const MAX_PROFILE_BYTES = 256 * 1024;

// Only the Deacon Plate page may use the relay. "null" is a page opened from a file on a laptop.
const ALLOWED_ORIGINS = ['https://mjfavuzza-debug.github.io', 'null'];

// Rough per-visitor limit. Each Cloudflare server keeps its own count, so this
// slows down abuse rather than stopping it. The spending limit in the Claude
// Console is the real safety net.
const hits = new Map();
function tooMany(ip, limit) {
  const hour = Math.floor(Date.now() / 3600000);
  const key = ip + ':' + hour;
  const n = (hits.get(key) || 0) + 1;
  hits.set(key, n);
  if (hits.size > 5000) hits.clear();
  return n > (limit || PER_VISITOR_PER_HOUR);
}

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin',
  };
}

function reply(status, body, origin) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors(origin) } });
}

// ---------- accounts ----------
const b64url = {
  enc(bytes) { let s = ''; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  dec(str) { str = str.replace(/-/g, '+').replace(/_/g, '/'); while (str.length % 4) str += '='; const bin = atob(str); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; },
};
const text = (s) => new TextEncoder().encode(s);

let googleKeys = null; // { at, keys }
async function googleKey(kid) {
  if (!googleKeys || Date.now() - googleKeys.at > 3600000 || !googleKeys.keys.some((k) => k.kid === kid)) {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/certs');
    googleKeys = { at: Date.now(), keys: (await res.json()).keys || [] };
  }
  const jwk = googleKeys.keys.find((k) => k.kid === kid);
  if (!jwk) return null;
  return crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
}

// Checks a "Sign in with Google" token: Google's signature, our client ID, not expired, email verified.
async function verifyGoogle(credential, clientId) {
  const parts = String(credential || '').split('.');
  if (parts.length !== 3) return null;
  let header, claims;
  try { header = JSON.parse(new TextDecoder().decode(b64url.dec(parts[0]))); claims = JSON.parse(new TextDecoder().decode(b64url.dec(parts[1]))); } catch (e) { return null; }
  if (header.alg !== 'RS256') return null;
  const key = await googleKey(header.kid);
  if (!key) return null;
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url.dec(parts[2]), text(parts[0] + '.' + parts[1]));
  if (!ok) return null;
  const now = Date.now() / 1000;
  if (claims.aud !== clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) || !(claims.exp > now) || !claims.sub || claims.email_verified === false) return null;
  return claims;
}

// Our own session token, so people stay signed in for 30 days. Signed with a key derived
// from a secret only this relay has (SESSION_SECRET if set, else the Claude key).
async function sessionKey(env) {
  const seed = env.SESSION_SECRET || ('deacon-plate-session:' + env.ANTHROPIC_API_KEY);
  const raw = await crypto.subtle.digest('SHA-256', text(seed));
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function makeSession(env, sub) {
  const body = b64url.enc(text(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400 })));
  const sig = await crypto.subtle.sign('HMAC', await sessionKey(env), text(body));
  return body + '.' + b64url.enc(sig);
}
async function readSession(env, request) {
  const m = (request.headers.get('Authorization') || '').match(/^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  const ok = await crypto.subtle.verify('HMAC', await sessionKey(env), b64url.dec(m[2]), text(m[1]));
  if (!ok) return null;
  const c = JSON.parse(new TextDecoder().decode(b64url.dec(m[1])));
  return c.exp > Date.now() / 1000 ? c.sub : null;
}

async function accountRoute(path, request, env, body, origin) {
  if (!env.PROFILES) return reply(500, { error: 'Accounts are not set up on the relay yet (no PROFILES storage).' }, origin);
  const clientId = env.GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID;
  if (path === '/auth/google') {
    if (!clientId) return reply(500, { error: 'Accounts are not set up on the relay yet (no Google client ID).' }, origin);
    const claims = await verifyGoogle(body.credential, clientId);
    if (!claims) return reply(401, { error: 'Google sign-in could not be checked. Try again.' }, origin);
    const user = { name: claims.name || '', email: claims.email || '', picture: claims.picture || '' };
    const saved = await env.PROFILES.get('u:' + claims.sub, 'json');
    return reply(200, { session: await makeSession(env, claims.sub), user, profile: saved ? saved.profile : null, updatedAt: saved ? saved.updatedAt : 0 }, origin);
  }
  const sub = await readSession(env, request);
  if (!sub) return reply(401, { error: 'Please sign in again.' }, origin);
  if (path === '/profile/get') {
    const saved = await env.PROFILES.get('u:' + sub, 'json');
    return reply(200, { profile: saved ? saved.profile : null, updatedAt: saved ? saved.updatedAt : 0 }, origin);
  }
  if (path === '/profile/save') {
    const json = JSON.stringify(body.profile || null);
    if (json.length > MAX_PROFILE_BYTES) return reply(413, { error: 'Profile too large.' }, origin);
    const updatedAt = Number(body.updatedAt) || Date.now();
    await env.PROFILES.put('u:' + sub, JSON.stringify({ profile: body.profile, updatedAt }));
    return reply(200, { ok: true, updatedAt }, origin);
  }
  if (path === '/profile/delete') {
    await env.PROFILES.delete('u:' + sub);
    return reply(200, { ok: true }, origin);
  }
  return reply(404, { error: 'Unknown request.' }, origin);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method === 'GET') return reply(200, { ok: true, service: 'Deacon Plate relay', ready: !!env.ANTHROPIC_API_KEY, accounts: !!env.PROFILES && !!(env.GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID) }, origin);
    if (request.method !== 'POST') return reply(405, { error: 'Use POST.' }, origin);
    if (!ALLOWED_ORIGINS.includes(origin)) return reply(403, { error: 'This relay only works from the Deacon Plate page.' }, origin);
    if (!env.ANTHROPIC_API_KEY) return reply(500, { error: 'The relay has no Claude key yet. Add the ANTHROPIC_API_KEY secret in Cloudflare.' }, origin);

    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const path = new URL(request.url).pathname;
    let body;
    try { body = await request.json(); } catch (e) { return reply(400, { error: 'Bad request.' }, origin); }
    if (path.startsWith('/auth/') || path.startsWith('/profile/')) {
      if (tooMany('acct:' + ip, 200)) return reply(429, { error: 'Too many requests. Try again later.' }, origin);
      return accountRoute(path, request, env, body, origin);
    }
    if (tooMany(ip)) return reply(429, { error: 'Too many messages this hour. Try again later.' }, origin);

    // Calendar: fetch a Google Calendar private iCal link for the planner. Browsers can't read
    // Google's link directly, so the relay passes it along. Only Google Calendar links are allowed,
    // so the relay can't be used to fetch other sites. Nothing is stored.
    if (new URL(request.url).pathname === '/calendar') {
      const url = String(body.url || '').trim().replace(/^webcal:\/\//i, 'https://');
      let u;
      try { u = new URL(url); } catch (e) { return reply(400, { error: "That doesn't look like a calendar link." }, origin); }
      if (u.protocol !== 'https:' || u.hostname !== 'calendar.google.com' || !u.pathname.startsWith('/calendar/ical/') || !u.pathname.endsWith('.ics')) {
        return reply(400, { error: 'Use the "Secret address in iCal format" from Google Calendar settings. It starts with https://calendar.google.com/calendar/ical/' }, origin);
      }
      const res = await fetch(u.toString(), { headers: { 'User-Agent': 'Deacon Plate relay' } });
      if (!res.ok) return reply(res.status === 404 ? 404 : 502, { error: res.status === 404 ? 'Google says that calendar link does not exist. Copy it again from Google Calendar settings.' : 'Google Calendar did not answer (' + res.status + ').' }, origin);
      const ics = await res.text();
      if (!ics.startsWith('BEGIN:VCALENDAR')) return reply(502, { error: 'That link did not return a calendar.' }, origin);
      if (ics.length > MAX_CALENDAR_BYTES) return reply(413, { error: 'That calendar is too large to read.' }, origin);
      return reply(200, { ics }, origin);
    }

    const system = String(body.system || '');
    const turns = Array.isArray(body.turns) ? body.turns.slice(-MAX_TURNS) : [];
    if (!system.startsWith('You are Deacon Plate') || system.length > MAX_SYSTEM_CHARS || !turns.length) {
      return reply(400, { error: 'Bad request.' }, origin);
    }
    const messages = turns.map((t) => ({ role: t.who === 'me' ? 'user' : 'assistant', content: String(t.text || '').slice(0, MAX_TURN_CHARS) }));
    if (messages[0].role !== 'user') return reply(400, { error: 'Bad request.' }, origin);

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: MAX_OUTPUT_TOKENS,
        // The menu part of the prompt barely changes between messages, so cache it.
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        messages,
      }),
    });
    if (!res.ok) {
      let detail = '';
      try { const j = await res.json(); detail = (j.error && j.error.message) || ''; } catch (e) { /* ignore */ }
      return reply(res.status === 529 ? 503 : res.status, { error: detail || 'Claude returned an error.' }, origin);
    }
    const data = await res.json();
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (!text.trim()) {
      return reply(502, { error: data.stop_reason === 'max_tokens' ? 'Claude ran out of room before it finished answering.' : 'Claude sent back an empty answer (' + (data.stop_reason || 'unknown reason') + ').', stop_reason: data.stop_reason || null }, origin);
    }
    return reply(200, { text, stop_reason: data.stop_reason || null }, origin);
  },
};

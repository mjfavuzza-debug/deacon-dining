// Deacon Plate relay: a Cloudflare Worker that holds the Claude API key so
// people using the public link never need their own key.
//
// Setup (Cloudflare dashboard, no install needed):
//   1. Workers & Pages > Create > Worker > name it "deacon-plate" > Deploy.
//   2. Edit code > replace everything with this file > Deploy.
//   3. Settings > Variables and Secrets > Add > Type "Secret",
//      name ANTHROPIC_API_KEY, value = your Claude key > Deploy.
// The key lives only in Cloudflare. Never put it in this file.

const MODEL = 'claude-haiku-5-5';
// Room for Claude to think through a harder request (like planning a meal after a workout)
// and still write its answer. Haiku output costs $0.50 per million tokens, so this is cheap.
const MAX_OUTPUT_TOKENS = 4000;
const MAX_SYSTEM_CHARS = 60000; // the full menu prompt is about 30,000 characters
const MAX_TURN_CHARS = 2000;
const MAX_TURNS = 12;
const PER_VISITOR_PER_HOUR = 40;

// Only the Deacon Plate page may use the relay. "null" is a page opened from a file on a laptop.
const ALLOWED_ORIGINS = ['https://mjfavuzza-debug.github.io', 'null'];

// Rough per-visitor limit. Each Cloudflare server keeps its own count, so this
// slows down abuse rather than stopping it. The spending limit in the Claude
// Console is the real safety net.
const hits = new Map();
function tooMany(ip) {
  const hour = Math.floor(Date.now() / 3600000);
  const key = ip + ':' + hour;
  const n = (hits.get(key) || 0) + 1;
  hits.set(key, n);
  if (hits.size > 5000) hits.clear();
  return n > PER_VISITOR_PER_HOUR;
}

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

function reply(status, body, origin) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors(origin) } });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method === 'GET') return reply(200, { ok: true, service: 'Deacon Plate relay', ready: !!env.ANTHROPIC_API_KEY }, origin);
    if (request.method !== 'POST') return reply(405, { error: 'Use POST.' }, origin);
    if (!ALLOWED_ORIGINS.includes(origin)) return reply(403, { error: 'This relay only works from the Deacon Plate page.' }, origin);
    if (!env.ANTHROPIC_API_KEY) return reply(500, { error: 'The relay has no Claude key yet. Add the ANTHROPIC_API_KEY secret in Cloudflare.' }, origin);

    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (tooMany(ip)) return reply(429, { error: 'Too many messages this hour. Try again later.' }, origin);

    let body;
    try { body = await request.json(); } catch (e) { return reply(400, { error: 'Bad request.' }, origin); }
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

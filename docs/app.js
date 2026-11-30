// Deacon Plate: the page. Draws everything and talks to the AI. The thinking lives in engine.js.
(function () {
  'use strict';
  const E = window.Engine;
  const MENU = window.MENU;
  const STORE = 'deaconplate.v1';
  const DEFAULT_MODEL = { gemini: 'gemini-flash-latest', claude: 'claude-haiku-5-5' };
  // Tried in this order when the model box in settings is blank. Names from ai.google.dev/gemini-api/docs/models, Nov 16, 2026.
  const RELAY_URL = ((window.DEACON_CONFIG || {}).relayUrl || '').trim();
  const GEMINI_MODELS = ['gemini-flash-latest', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash'];
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const now = () => new Date();

  if (!MENU || !MENU.locations) {
    $('#banner').innerHTML = '<div class="banner">No menu data found. Run the collector (see README) so that menu-data.js exists next to this page.</div>';
    return;
  }

  // ---------- saved state ----------
  function load() {
    const fresh = E.newState();
    try {
      const raw = localStorage.getItem(STORE);
      if (raw) {
        const s = JSON.parse(raw);
        Object.assign(fresh, s);
        fresh.prefs = Object.assign(E.newState().prefs, s.prefs || {});
        fresh.ai = Object.assign(E.newState().ai, s.ai || {});
        fresh.goals = Object.assign(E.newState().goals, s.goals || {});
      }
    } catch (e) { /* storage blocked: run without saving */ }
    // Nov 30, 2026: the shared relay replaced personal Gemini keys as the default.
    if (!fresh.aiV2) { fresh.ai.provider = 'relay'; fresh.aiV2 = true; }
    const keys = Object.keys(fresh.days || {}).sort();
    while (keys.length > 14) delete fresh.days[keys.shift()];
    return fresh;
  }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* ignore */ } }

  const state = load();
  const chat = []; // {who, text, notes, cards}
  const cards = {}; // card id -> {locId, locName, plate, shuffle}
  let cardSeq = 0;
  let seed = Math.floor(Math.random() * 1000) + 1;
  let lastMains = [];
  let busy = false;

  // ---------- banner ----------
  function renderBanner() {
    const msgs = [];
    if (MENU.date !== E.dayKey(now())) {
      const d = new Date(MENU.date + 'T12:00:00');
      msgs.push('Showing the menu from ' + d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }) + ". Today's menu has not been collected yet, so dishes may differ.");
    }
    if (MENU.noHallMenus) msgs.push('The Pit and North have no menus posted today, which usually means they are closed for a break. Places that are open still show below.');
    if (MENU.snapshot) msgs.push('Starter data: ' + MENU.snapshot + '. Breakfast and lunch appear once the daily collector runs.');
    $('#banner').innerHTML = msgs.length ? '<div class="banner">' + msgs.map(esc).join('<br>') + '</div>' : '';
  }

  // ---------- likes and dislikes ----------
  const THUMB = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M7 11v9H4v-9h3Zm2 9h7.6a2 2 0 0 0 2-1.6l1.3-6.4A2 2 0 0 0 18 9.6h-4.5l.7-3.6a1.6 1.6 0 0 0-2.8-1.3L9 9.4V20Z" fill="currentColor"/></svg>';
  function tasteButtons(name) {
    const liked = (state.prefs.likes || []).includes(name);
    return '<span class="taste"><button class="t-up' + (liked ? ' on' : '') + '" data-like="' + esc(name) + '" aria-pressed="' + liked + '" aria-label="' + (liked ? 'Unlike ' : 'Like ') + esc(name) + '" title="' + (liked ? 'Favorite. Tap to undo' : 'Like: suggest this more') + '">' + THUMB + '</button>' +
      '<button class="t-down" data-dislike="' + esc(name) + '" aria-label="Never suggest ' + esc(name) + '" title="Never suggest this">' + THUMB + '</button></span>';
  }

  // ---------- the day (black area at the top) ----------
  const ARC = 270.2; // length of the dial's half circle
  let lastOffset = ARC;
  const fmt = (n) => Number(n).toLocaleString('en-US');

  function meter(label, value, goal) {
    const pct = goal > 0 ? Math.min(100, Math.round((value / goal) * 100)) : 0;
    return '<div class="meter' + (value >= goal ? ' hit' : '') + '"><span>' + label + '</span><div class="rail"><i style="width:' + pct + '%"></i></div><span class="num">' + value + ' of ' + goal + 'g</span></div>';
  }
  function renderToday() {
    const t = E.dayTotals(state, now());
    const pct = t.budget > 0 ? Math.min(1, t.eaten.cal / t.budget) : 0;
    const offset = ARC * (1 - pct);
    const week = E.weekSummary(state, now());
    const hits = week.filter((d) => d.proteinHit).length;
    $('#today').innerHTML =
      '<div class="dial' + (t.left < 0 ? ' over' : '') + '"><svg viewBox="0 0 200 112" aria-hidden="true">' +
      '<path class="track" d="M 14 100 A 86 86 0 0 1 186 100" fill="none" stroke-width="14" stroke-linecap="round"/>' +
      '<path class="fill" d="M 14 100 A 86 86 0 0 1 186 100" fill="none" stroke-width="14" stroke-linecap="round" stroke-dasharray="' + ARC + '" stroke-dashoffset="' + lastOffset + '"/></svg>' +
      '<div class="dial-read"><b>' + fmt(Math.abs(t.left)) + '</b><span>calories ' + (t.left >= 0 ? 'left' : 'over') + ' of ' + fmt(t.budget) + '</span></div></div>' +
      '<div><div class="meters">' + meter('Protein', t.eaten.protein, state.goals.protein) + meter('Carbs', t.eaten.carbs, state.goals.carbs) + meter('Fat', t.eaten.fat, state.goals.fat) + '</div>' +
      '<div class="hero-foot"><div class="week" title="Last 7 days. Gold means you hit your protein goal.">' + week.map((d) => '<i class="' + (d.proteinHit ? 'hit' : d.logged ? 'logged' : '') + (d.today ? ' today' : '') + '">' + d.letter + '</i>').join('') + '</div>' +
      '<span>' + (hits ? 'Protein goal hit ' + hits + ' of the last 7 days. ' : '') + (t.burned ? 'Burned ' + fmt(t.burned) + ' in workouts, added to your budget.' : state.goalsSet ? 'Tell me about a workout and I add it to your budget.' : 'These are the standard label goals. Set your own in settings.') + '</span></div></div>';
    const fill = $('#today .fill');
    requestAnimationFrame(() => { if (fill) fill.setAttribute('stroke-dashoffset', offset); });
    lastOffset = offset;
    renderLogged();
  }

  function renderLogged() {
    const log = E.dayLog(state, now());
    $('#logged').innerHTML = '<h2>Logged today</h2>' + (log.length
      ? '<ul class="log">' + log.map((e) =>
        '<li><span>' + esc(e.name) + (e.servings && e.servings !== 1 ? ' x' + e.servings : '') + (e.loc ? ' <span class="meta">' + esc(e.loc) + '</span>' : '') + '</span><span class="meta">' +
        (e.type === 'food' ? e.cal + ' cal, ' + e.protein + 'g protein' : 'burned ' + e.cal + ' cal' + (e.est ? ' (estimate)' : '')) +
        ' <button class="x" data-remove="' + esc(e.id) + '" aria-label="Remove ' + esc(e.name) + '">&times;</button></span></li>').join('') + '</ul>'
      : '<p class="empty">Nothing yet. Tap "I ate this" on a ticket, add items from a menu, or just tell me in the chat.</p>');
  }

  // ---------- trends ----------
  const LOC_NAME = { pit: 'the Pit', north: 'North' };
  function renderTrends() {
    const t = window.HISTORY && E.menuTrends(window.HISTORY, E.dayKey(now()));
    if (!t || t.days < 3) { $('#trends').hidden = true; return; }
    const short = (k) => new Date(k + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const leader = t.wins.north >= t.wins.pit ? 'north' : 'pit';
    const total = t.proteinDays.length;
    // Small paired bar chart: high-protein dinner mains per day, the Pit vs North.
    const max = Math.max(1, ...t.proteinDays.map((d) => Math.max(d.pit, d.north)));
    const W = 560, H = 150, padL = 24, padB = 26, slot = (W - padL) / Math.max(1, total), bw = Math.min(16, slot / 3);
    const y = (v) => H - padB - (v / max) * (H - padB - 14);
    let bars = '';
    t.proteinDays.forEach((d, i) => {
      const x = padL + i * slot + slot / 2;
      bars += '<rect class="b-pit" x="' + (x - bw - 1) + '" y="' + y(d.pit) + '" width="' + bw + '" height="' + (H - padB - y(d.pit)) + '" rx="3"><title>' + short(d.day) + ': the Pit ' + d.pit + '</title></rect>' +
        '<rect class="b-north" x="' + (x + 1) + '" y="' + y(d.north) + '" width="' + bw + '" height="' + (H - padB - y(d.north)) + '" rx="3"><title>' + short(d.day) + ': North ' + d.north + '</title></rect>' +
        '<text x="' + x + '" y="' + (H - 8) + '" text-anchor="middle">' + short(d.day).replace(/^\w+ /, '') + '</text>';
    });
    for (let v = 0; v <= max; v += Math.max(1, Math.ceil(max / 3))) bars += '<text x="' + (padL - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + v + '</text><line x1="' + padL + '" x2="' + W + '" y1="' + y(v) + '" y2="' + y(v) + '" />';
    const list = (arr) => arr.map((x) => '<li>' + x + '</li>').join('');
    $('#trends').innerHTML = '<h2>What ' + t.days + ' days of menus show</h2>' +
      '<p class="trend-lead"><b>' + (LOC_NAME[leader].charAt(0).toUpperCase() + LOC_NAME[leader].slice(1)) + '</b> had more high-protein dinner options on <b>' + t.wins[leader] + ' of ' + total + '</b> days both halls served dinner.</p>' +
      '<div class="chart"><svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Dinner dishes with 25 grams of protein or more, per day, the Pit versus North">' + bars + '</svg>' +
      '<div class="key"><span><i class="k-pit"></i>The Pit</span><span><i class="k-north"></i>North</span><span>Dinner dishes with 25g+ protein</span></div></div>' +
      '<div class="trend-grid">' +
      (t.lean.length ? '<div><h3>Most protein for the calories</h3><ul>' + list(t.lean.map((d) => esc(d.name) + ' <span>' + d.protein + 'g in ' + d.cal + ' cal, on ' + d.days + ' of ' + t.days + ' days</span>')) + '</ul></div>' : '') +
      (t.weekly.length ? '<div><h3>Only on certain days</h3><ul>' + list(t.weekly.map((d) => esc(d.name) + ' <span>every ' + d.weekday + ' so far (' + d.times + 'x)</span>')) + '</ul></div>' : '') +
      (t.fresh.length ? '<div><h3>New today</h3><ul>' + list(t.fresh.map((n) => esc(n))) + '</ul></div>' : '') +
      (t.regulars.length ? '<div><h3>Regulars</h3><ul>' + list(t.regulars.map((d) => esc(d.name) + ' <span>' + d.days + ' of ' + t.days + ' days, ' + d.where.map((w) => LOC_NAME[w]).join(' and ') + '</span>')) + '</ul></div>' : '') +
      '</div><p class="note">Collected automatically from dining.wfu.edu every morning, ' + short(t.from) + ' to ' + short(t.to) + ': ' + t.records.toLocaleString('en-US') + ' menu entries, ' + t.dishes.toLocaleString('en-US') + ' different dishes. Halls were closed Nov 26 to 28 for Thanksgiving.</p>';
  }

  // ---------- places ----------
  let pickLoc = null; // a place the student tapped, or null for "best right now"
  function renderPlaces() {
    $('#places').innerHTML = '<div class="places-inner">' + MENU.locations.map((l) => {
      const st = E.placeStatus(l, now());
      return '<button class="place ' + st.state + (pickLoc === l.id ? ' on' : '') + '" data-place="' + esc(l.id) + '"' + (st.state === 'closed' ? ' disabled' : '') + '><span class="dot"></span><b>' + esc(l.name) + '</b><small>' + esc(st.text) + '</small></button>';
    }).join('') + '</div>';
  }

  // ---------- tickets ----------
  function registerCard(c) { cardSeq += 1; const id = 'c' + cardSeq; cards[id] = c; return id; }

  function plateHTML(id, opts) {
    const c = cards[id];
    opts = opts || {};
    const just = c.justEaten;
    c.justEaten = false;
    return '<div class="plate' + (opts.mini ? ' mini' : '') + (c.eaten ? ' eaten' : '') + (just ? ' just-eaten' : '') + '">' +
      '<div class="stamp">Logged</div>' +
      '<h3>' + esc(c.title || c.locName) + '</h3>' +
      '<div class="where">' + (opts.top ? '<span class="tag top">Top pick</span>' : '') + (c.status === 'open' ? '<span class="tag open">Open now</span>' : c.status === 'later' ? '<span class="tag">Opens later</span>' : '') + esc(c.sub || '') + '</div><ul>' +
      c.plate.items.map((i) => '<li><span class="what">' + (i.servings !== 1 ? i.servings + ' x ' : '') + esc(i.name) + (i.station ? '<span class="st">' + esc(i.station) + (i.serving ? ', ' + esc(i.serving) + (i.servings !== 1 ? ' each' : '') : '') + '</span>' : '') + '</span><span class="lead"></span><span class="nums">' + i.cal + ' cal, ' + i.protein + 'g protein</span>' + (c.eaten ? '' : tasteButtons(i.name)) + '</li>').join('') +
      '</ul><div class="total"><b>' + fmt(c.plate.totals.cal) + ' cal</b><b>' + c.plate.totals.protein + 'g protein</b><span>' + c.plate.totals.carbs + 'g carbs, ' + c.plate.totals.fat + 'g fat</span></div>' +
      '<div class="actions"><button class="gold" data-eat="' + id + '"' + (c.eaten ? ' disabled' : '') + '>' + (c.eaten ? 'Logged' : 'I ate this') + '</button>' +
      (c.shuffle && !c.eaten ? '<button class="quiet dark" data-shuffle="' + id + '">Shuffle</button>' : '') + '</div></div>';
  }

  function pickCards(only, count) {
    const ranked = E.rankLocations(MENU, state, now(), { seed, only: only || undefined, avoidIds: lastMains });
    return ranked.slice(0, count || 3).map((r) => registerCard({
      locId: r.loc.id, locName: r.loc.name, title: r.loc.name, status: r.status,
      sub: r.loc.where + ', ' + E.placeStatus(r.loc, now()).text.replace(/^./, (ch) => ch.toLowerCase()), plate: r.plate, shuffle: true,
    }));
  }

  let pickId = null;
  function newPick() { pickId = pickCards(pickLoc, 1)[0] || null; drawPick(); }
  function drawPick() {
    const target = E.mealTarget(state, now());
    const head = '<div class="pick-head"><div><h2>' + (pickLoc ? 'What to get here' : 'Where to eat right now') + '</h2><p>Aiming for about ' + target.cal + ' cal and at least ' + target.protein + 'g protein' + (state.mode !== 'balanced' ? ', ' + esc(state.mode.replace('-', ' ')) : '') + '</p></div>' +
      '<button class="plan-btn" data-plan="open">' + (planOpen ? 'Update my day plan' : 'Plan my whole day') + '</button></div>';
    if (!pickId) {
      $('#pick').innerHTML = head + '<div class="panel"><p class="empty">' + (pickLoc ? 'Nothing here fits your food preferences right now. Tap another place above.' : 'Everything is closed for the rest of today. Check back in the morning.') + '</p></div>';
      return;
    }
    $('#pick').innerHTML = head + plateHTML(pickId, { top: !pickLoc }) + (target.note ? '<p class="note">' + esc(target.note) + '</p>' : '') +
      (pickLoc ? '<p class="note"><button class="quiet dark small" data-place="">Back to the best place right now</button></p>' : '');
  }
  function renderPick() { newPick(); }

  // ---------- chat ----------
  function say(who, text, extra) {
    chat.push(Object.assign({ who, text: text || '' }, extra || {}));
    renderChat();
  }
  function renderChat() {
    const box = $('#messages');
    box.innerHTML = chat.map((m) => {
      let html = '';
      if (m.text || (m.notes && m.notes.length)) {
        html += '<div class="msg ' + m.who + (m.typing ? ' typing' : '') + '">' + esc(m.text) + (m.notes || []).map((n) => '<span class="logged' + (/^(Skipped|I need|Nothing)/.test(n) ? ' miss' : '') + '">' + esc(n) + '</span>').join('') + '</div>';
      }
      if (m.cards && m.cards.length) html += '<div class="msg bot wide">' + m.cards.map((id, i) => plateHTML(id, { mini: true, top: m.rank && i === 0 })).join('') + '</div>';
      return html;
    }).join('');
    box.scrollTop = box.scrollHeight;
  }

  function leftLine() {
    const t = E.dayTotals(state, now());
    return t.left >= 0 ? t.left + ' cal left today, ' + Math.max(0, t.proteinLeft) + 'g protein to go.' : 'You are ' + Math.abs(t.left) + ' cal over your goal today. One day does not matter much.';
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // 'relay' (shared key in Cloudflare), 'gemini' or 'claude' (the person's own key), or 'off' (built-in brain only)
  function chatMode() {
    const p = state.ai.provider;
    if ((p === 'gemini' || p === 'claude') && state.ai.key) return p;
    if (RELAY_URL) return 'relay';
    if (state.ai.key) return p === 'claude' ? 'claude' : 'gemini'; // a key saved before the relay existed
    return 'off';
  }

  async function relayOnce(sys, turns) {
    let res;
    try {
      res = await fetch(RELAY_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ system: sys, turns }) });
    } catch (e) {
      const err = new Error("Couldn't reach Deacon Plate's AI. Check your internet connection.");
      err.status = 0;
      throw err;
    }
    if (res.ok) {
      const text = ((await res.json()).text || '').trim();
      if (text) return text;
      const err = new Error("Deacon Plate's AI couldn't finish that answer.");
      err.status = 502;
      throw err;
    }
    let detail = '';
    try { detail = (await res.json()).error || ''; } catch (e) { /* ignore */ }
    const st = res.status;
    const err = new Error(st === 502 ? "Deacon Plate's AI couldn't finish that answer." : st === 429 ? (detail || 'Too many messages right now.') : st === 503 || st === 500 || st === 529 ? "Claude's servers are busy right now. Try again in a minute." : "Deacon Plate's AI answered with an error (" + st + ')' + (detail ? ': ' + detail.slice(0, 140) : '.'));
    err.status = st;
    throw err;
  }

  async function geminiOnce(model, sys, turns) {
    return fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': state.ai.key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sys }] },
        contents: turns.map((t) => ({ role: t.who === 'me' ? 'user' : 'model', parts: [{ text: t.text }] })),
        generationConfig: { responseMimeType: 'application/json', temperature: 0.5 },
      }),
    });
  }

  async function errorFrom(res) {
    let detail = '';
    try { const j = await res.json(); detail = (j.error && (j.error.message || j.error.type)) || ''; } catch (e) { /* ignore */ }
    const st = res.status;
    const msg = st === 429 ? 'The AI is at its usage limit right now (free keys have a daily cap).'
      : st === 401 || st === 403 || (st === 400 && /key/i.test(detail)) ? 'The AI key was not accepted. Check it in settings.'
      : st === 503 || st === 500 || st === 529 ? "The AI company's servers are overloaded right now. Try again in a minute."
      : 'The AI service answered with an error (' + st + ').';
    const err = new Error(msg + (detail && !/key/i.test(msg) ? ' Their message: "' + detail.slice(0, 140) + '"' : ''));
    err.status = st;
    return err;
  }

  async function callAI(sys, turns) {
    const provider = chatMode();
    if (provider === 'relay') {
      try { return await relayOnce(sys, turns); } catch (e) {
        if (e.status !== 503 && e.status !== 500) throw e;
        await wait(1500); // busy: one more try
        return relayOnce(sys, turns);
      }
    }
    const chosen = (state.ai.model || '').trim();
    if (provider === 'gemini') {
      // A busy or missing model is common on free keys, so try a few before giving up.
      const models = chosen ? [chosen] : GEMINI_MODELS;
      let lastErr = null;
      for (const model of models) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const res = await geminiOnce(model, sys, turns);
          if (res.ok) {
            const data = await res.json();
            return (((data.candidates || [])[0] || {}).content || { parts: [] }).parts.map((p) => p.text || '').join('');
          }
          lastErr = await errorFrom(res);
          if (lastErr.status === 401 || lastErr.status === 403 || lastErr.status === 400) throw lastErr; // a bad key will not get better
          if (lastErr.status === 503 || lastErr.status === 500) { await wait(1200); continue; } // overloaded: one more try on this model
          break; // 404 or 429: move to the next model
        }
      }
      throw lastErr;
    }
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': state.ai.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: chosen || DEFAULT_MODEL.claude, max_tokens: 1024, system: sys, messages: turns.map((t) => ({ role: t.who === 'me' ? 'user' : 'assistant', content: t.text })) }),
    });
    if (!res.ok) throw await errorFrom(res);
    const data = await res.json();
    return (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  }

  // Recent conversation as alternating turns, starting with the student.
  function recentTurns() {
    const out = [];
    for (const m of chat.slice(-12)) {
      const text = [m.text].concat(m.notes || []).filter(Boolean).join(' ');
      if (!text || m.typing) continue;
      if (out.length && out[out.length - 1].who === m.who) out[out.length - 1].text += '\n' + text;
      else out.push({ who: m.who, text });
    }
    while (out.length && out[0].who !== 'me') out.shift();
    return out;
  }

  async function send(text) {
    text = String(text || '').trim();
    if (!text || busy) return;
    busy = true;
    $('#send').disabled = true;
    say('me', text);
    let out;
    if (chatMode() !== 'off') {
      chat.push({ who: 'bot', text: 'Thinking...', typing: true });
      renderChat();
      try {
        const sys = E.buildSystemPrompt(state, MENU, now());
        const raw = await callAI(sys.text, recentTurns());
        out = E.parseModelReply(raw);
        out.index = sys.index;
      } catch (e) {
        out = E.localBrain(text, state, MENU, now());
        out.reply = (e.message || 'The AI could not be reached.') + '\nUsing my built-in brain for now. ' + out.reply;
      }
      chat.pop();
    } else {
      out = E.localBrain(text, state, MENU, now());
    }
    const res = E.applyActions(state, out.actions, MENU, now(), out.index);
    save();
    const cardIds = res.plates.map((p) => registerCard({ locName: p.locName, title: p.title || p.locName, sub: p.title ? p.locName : '', plate: p.plate, shuffle: false }));
    // A recommendation goes on the big ticket instead of repeating it inside the chat.
    let pickLine = '';
    if (res.recommend) {
      seed += 1;
      pickLoc = typeof res.recommend === 'string' && MENU.locations.some((l) => l.id === res.recommend) ? res.recommend : null;
    }
    renderToday();
    renderPlaces();
    newPick();
    if (res.recommend) {
      const c = pickId && cards[pickId];
      pickLine = c
        ? '\n' + c.locName + ': ' + c.plate.items.map((i) => (i.servings !== 1 ? i.servings + ' x ' : '') + i.name).join(', ') + ' (' + c.plate.totals.cal + ' cal, ' + c.plate.totals.protein + 'g protein). It is on the ticket, with a shuffle button if you want something else.'
        : '\nEverything I track is closed for the rest of today.';
    }
    if (res.planDay) { openPlan(true); pickLine += '\nYour plan for the rest of today is up top.'; } else if (planOpen) renderPlan();
    const logged = (out.actions || []).some((a) => /^log_|undo/.test(a.type));
    say('bot', (out.reply || (res.notes.length ? 'Done.' : 'Okay.')) + pickLine + (logged ? '\n' + leftLine() : ''), { notes: res.notes, cards: cardIds });
    busy = false;
    $('#send').disabled = false;
  }

  // ---------- plan the whole day ----------
  let planOpen = false;
  let planSeed = 1;
  let calCache = null; // { url, at, events, error }

  async function loadCalendar(force) {
    if (!state.calUrl) return { events: [], none: true };
    if (!RELAY_URL) return { events: [], error: 'The calendar needs the shared relay, which is not set up.' };
    if (!force && calCache && calCache.url === state.calUrl && Date.now() - calCache.at < 30 * 60000) return calCache;
    try {
      const res = await fetch(RELAY_URL.replace(/\/+$/, '') + '/calendar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: state.calUrl }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'The calendar could not be read (' + res.status + ').');
      calCache = { url: state.calUrl, at: Date.now(), events: window.Cal.parseEvents(j.ics || '') };
    } catch (e) {
      calCache = { url: state.calUrl, at: Date.now(), events: [], error: e.message || "Couldn't reach your calendar." };
    }
    return calCache;
  }

  async function openPlan(reseed) {
    planOpen = true;
    if (reseed) planSeed += 1;
    const box = $('#plan');
    box.hidden = false;
    if (!box.innerHTML) box.innerHTML = '<p class="note">Reading your day...</p>';
    const cal = await loadCalendar(false);
    renderPlan(cal);
    drawPick();
  }

  function renderPlan(cal) {
    cal = cal || calCache || { events: [], none: !state.calUrl };
    const busyToday = window.Cal ? window.Cal.busyOn(cal.events || [], now()) : [];
    const wo = state.workoutPlan || { on: true, name: 'Lifting', min: 60 };
    const p = E.planDay(MENU, state, now(), busyToday, { workout: wo.on, workoutName: wo.name, workoutMin: wo.min, seed: planSeed });
    const clock = (m) => E.fmtClock(m);
    let calLine;
    if (cal.error) calLine = '<p class="plan-warn">' + esc(cal.error) + ' Planned without your classes. You can fix the link in settings.</p>';
    else if (cal.none) calLine = '<p class="note">Add your Google Calendar in settings and I will plan around your classes.</p>';
    else calLine = '<p class="note">Planned around ' + (busyToday.length ? busyToday.length + (busyToday.length === 1 ? ' event' : ' events') + ' on your calendar today' : 'your calendar (nothing else on it today)') + '.</p>';
    const rows = p.items.map((it) => {
      if (it.type === 'busy') return '<li class="tl busy"><time>' + clock(it.start) + '</time><div class="tl-block"><b>' + esc(it.title) + '</b><span>until ' + clock(it.end) + '</span></div></li>';
      if (it.type === 'workout') return '<li class="tl workout"><time>' + clock(it.start) + '</time><div class="tl-block"><b>Workout: ' + esc(it.title.toLowerCase()) + ', ' + Math.round((it.end - it.start)) + ' min</b><span>About ' + it.burn + ' cal burned, added to your budget. The next meal leans toward protein.</span></div></li>';
      const id = registerCard({ locId: it.loc.id, locName: it.loc.name, title: it.title + ' at ' + it.loc.name, sub: clock(it.start) + (it.quick ? ', a quick one between classes' : '') + (it.afterWorkout ? ', after your workout' : ''), plate: it.plate, shuffle: false, planned: true });
      return '<li class="tl meal"><time>' + clock(it.start) + '</time><div>' + plateHTML(id, { mini: true }) + '</div></li>';
    }).join('');
    const t = p.totals;
    $('#plan').innerHTML = '<div class="pick-head"><div><h2>Your day</h2><p>With this plan: ' + t.eaten.toLocaleString('en-US') + ' of ' + t.goal.toLocaleString('en-US') + ' cal, ' + t.protein + ' of ' + t.proteinGoal + 'g protein</p></div>' +
      '<span class="row"><button class="quiet dark small" data-plan="again">Try another plan</button><button class="quiet dark small" data-plan="close">Close</button></span></div>' +
      calLine + (p.items.length ? '<ol class="timeline">' + rows + '</ol>' : '<p class="empty">Nothing left to plan today. Check back tomorrow morning.</p>') +
      p.notes.map((n) => '<p class="note">' + esc(n) + '</p>').join('');
  }

  // ---------- browse ----------
  function fillBrowseSelects() {
    $('#b-loc').innerHTML = MENU.locations.map((l) => '<option value="' + esc(l.id) + '">' + esc(l.name) + '</option>').join('');
    fillMealSelect();
  }
  function fillMealSelect() {
    const loc = MENU.locations.find((l) => l.id === $('#b-loc').value) || MENU.locations[0];
    const am = E.activeMeal(loc, now());
    $('#b-meal').innerHTML = loc.meals.map((m, i) => '<option value="' + i + '"' + (am && am.meal === m ? ' selected' : '') + '>' + esc(m.name + (m.hours ? ' (' + m.hours + ')' : '')) + '</option>').join('');
    renderBrowse();
  }
  function renderBrowse() {
    const loc = MENU.locations.find((l) => l.id === $('#b-loc').value) || MENU.locations[0];
    const meal = loc.meals[Number($('#b-meal').value) || 0];
    const q = $('#b-search').value.trim().toLowerCase();
    if (!meal) { $('#browse').innerHTML = '<p class="note">No menu published.</p>'; return; }
    let html = loc.note ? '<p class="note">' + esc(loc.note) + '</p>' : '';
    let shown = 0;
    for (const st of meal.stations) {
      const rows = st.items.map((id) => ({ id, r: MENU.recipes[id] })).filter((x) => x.r && E.okForPrefs(x.r, state.prefs) && (!q || x.r.name.toLowerCase().includes(q) || st.name.toLowerCase().includes(q)));
      if (!rows.length) continue;
      shown += rows.length;
      html += '<details class="station"' + (q || meal.stations.length <= 4 ? ' open' : '') + '><summary>' + esc(st.name) + ' <span>' + rows.length + '</span></summary>' + rows.map((x) =>
        '<div class="item"><div><div class="n">' + esc(x.r.name) + '</div><div class="m">' + (x.r.serving ? esc(x.r.serving) + ' · ' : '') + x.r.cal + ' cal · ' + (x.r.protein || 0) + 'g protein · ' + (x.r.carbs || 0) + 'g carbs · ' + (x.r.fat || 0) + 'g fat' +
        (x.r.flag ? ' <span class="flag">(numbers look off on the dining site)</span>' : '') + (x.r.allergens ? '<br>Contains: ' + esc(x.r.allergens) : '') + '</div></div>' +
        '<span class="item-actions">' + tasteButtons(x.r.name) + '<button class="small" data-add="' + esc(x.id) + '" data-loc="' + esc(loc.name) + '" aria-label="Log ' + esc(x.r.name) + '">+ Ate</button></span></div>').join('') + '</details>';
    }
    $('#browse').innerHTML = shown ? html : '<p class="note">Nothing matches' + (q ? ' "' + esc(q) + '"' : '') + ' with your food preferences.</p>';
  }

  // ---------- settings ----------
  function openSettings() {
    $('#g-cal').value = state.goals.cal; $('#g-protein').value = state.goals.protein; $('#g-carbs').value = state.goals.carbs; $('#g-fat').value = state.goals.fat;
    $('#s-mode').value = state.mode; $('#s-weight').value = state.weightLb || '';
    $('#p-diet').value = state.prefs.diet; $('#p-pork').checked = !!state.prefs.noPork; $('#p-gluten').checked = !!state.prefs.noGluten; $('#p-avoid').value = (state.prefs.avoid || []).join(', ');
    $('#ai-provider').value = state.ai.provider; $('#ai-key').value = state.ai.key || ''; $('#ai-model').value = state.ai.model || '';
    $('#ai-model').placeholder = DEFAULT_MODEL[state.ai.provider] || '';
    $('#cal-url').value = state.calUrl || '';
    const wo = state.workoutPlan || { on: true, name: 'Lifting', min: 60 };
    $('#w-on').checked = wo.on; $('#w-name').value = wo.name; $('#w-min').value = wo.min;
    showKeyFields();
    renderTastes();
    $('#settings').showModal();
  }
  function saveSettings() {
    const n = (id, lo, hi, fallback) => { const v = parseFloat($(id).value); return isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback; };
    const before = JSON.stringify(state.goals);
    state.goals = { cal: n('#g-cal', 800, 6000, state.goals.cal), protein: n('#g-protein', 10, 400, state.goals.protein), carbs: n('#g-carbs', 10, 900, state.goals.carbs), fat: n('#g-fat', 10, 400, state.goals.fat) };
    if (JSON.stringify(state.goals) !== before) state.goalsSet = true;
    state.mode = $('#s-mode').value;
    state.weightLb = parseFloat($('#s-weight').value) || null;
    state.prefs = { likes: state.prefs.likes || [], dislikes: state.prefs.dislikes || [], diet: $('#p-diet').value, noPork: $('#p-pork').checked, noGluten: $('#p-gluten').checked, avoid: $('#p-avoid').value.split(',').map((s) => s.trim()).filter(Boolean) };
    state.ai = { provider: $('#ai-provider').value, key: $('#ai-key').value.trim(), model: $('#ai-model').value.trim() };
    const newCal = $('#cal-url').value.trim();
    if (newCal !== (state.calUrl || '')) calCache = null;
    state.calUrl = newCal;
    state.workoutPlan = { on: $('#w-on').checked, name: $('#w-name').value, min: n('#w-min', 15, 180, 60) };
    save();
    refreshAll();
    if (planOpen) openPlan(false);
  }

  function renderTastes() {
    const box = $('#tastes');
    if (!box) return;
    const chip = (n, kind) => '<span class="chip ' + kind + '">' + esc(n) + ' <button type="button" data-untaste="' + esc(n) + '" aria-label="Remove ' + esc(n) + '">&times;</button></span>';
    const L = state.prefs.likes || [], D = state.prefs.dislikes || [];
    box.innerHTML = (L.length || D.length)
      ? (L.length ? '<p class="hint">Favorites</p><div class="chips-row">' + L.map((n) => chip(n, 'like')).join('') + '</div>' : '') + (D.length ? '<p class="hint">Never suggest</p><div class="chips-row">' + D.map((n) => chip(n, 'dislike')).join('') + '</div>' : '')
      : '<p class="hint">Tap the thumbs next to any dish to like it or rule it out. They show up here.</p>';
  }

  function showKeyFields() {
    const own = $('#ai-provider').value !== 'relay';
    $('#own-key').hidden = !own;
    $('#ai-model').placeholder = DEFAULT_MODEL[$('#ai-provider').value] || '';
  }

  function renderHint() {
    const m = chatMode();
    $('#ai-hint').textContent = m === 'relay' ? 'AI chat is on. Type anything: what you ate, a workout, or a question.'
      : m === 'off' ? 'AI chat is off right now. The buttons and simple phrases like "ran 30 minutes" still work.'
      : 'AI chat is on, using your own ' + (m === 'claude' ? 'Claude' : 'Gemini') + ' key.';
  }
  function refreshAll() { renderBanner(); renderToday(); renderPlaces(); renderPick(); renderTrends(); renderBrowse(); renderHint(); }

  // ---------- events ----------
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('button');
    if (!t) return;
    if (t.dataset.plan) {
      if (t.dataset.plan === 'close') { planOpen = false; $('#plan').hidden = true; drawPick(); }
      else { openPlan(t.dataset.plan === 'again'); if (t.dataset.plan === 'open' && $('#plan').scrollIntoView) $('#plan').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      return;
    }
    if (t.dataset.like !== undefined || t.dataset.dislike !== undefined) {
      const name = t.dataset.like !== undefined ? t.dataset.like : t.dataset.dislike;
      const up = t.dataset.like !== undefined;
      const wasLiked = (state.prefs.likes || []).includes(name);
      E.setTaste(state.prefs, name, up ? !wasLiked || null : false);
      save();
      if (!up) {
        // Swap the disliked dish out of any open ticket right away.
        for (const [id, c] of Object.entries(cards)) {
          if (c.eaten || !c.locId || !c.plate.items.some((i) => i.name === name)) continue;
          const loc = MENU.locations.find((l) => l.id === c.locId);
          const am = loc && E.activeMeal(loc, now());
          const p = am && E.buildPlate(MENU, am.meal, E.mealTarget(state, now()), state.prefs, { seed: ++seed, kind: loc.kind });
          if (p) c.plate = p;
        }
        say('bot', "Got it. I won't suggest " + name + ' again. You can undo this in settings.');
      }
      drawPick(); renderChat(); renderBrowse(); renderTastes();
    } else if (t.dataset.untaste !== undefined) {
      E.setTaste(state.prefs, t.dataset.untaste, null);
      save(); renderTastes(); drawPick(); renderBrowse();
    } else if (t.dataset.place !== undefined) {
      pickLoc = t.dataset.place && pickLoc !== t.dataset.place ? t.dataset.place : null;
      renderPlaces();
      newPick();
    } else if (t.dataset.eat) {
      const c = cards[t.dataset.eat];
      if (!c || c.eaten) return;
      for (const i of c.plate.items) E.logFood(state, now(), MENU.recipes[i.id], i.servings, c.locName);
      c.eaten = true;
      c.justEaten = true;
      save();
      const fromChat = !!t.closest('#messages');
      if (!fromChat) drawPick();
      c.justEaten = fromChat;
      if (planOpen) renderPlan();
      say('bot', 'Logged the ' + c.locName + ' plate: ' + c.plate.totals.cal + ' cal, ' + c.plate.totals.protein + 'g protein.\n' + leftLine());
      renderToday();
      if (fromChat) newPick();
    } else if (t.dataset.shuffle) {
      const c = cards[t.dataset.shuffle];
      if (!c) return;
      seed += 1;
      lastMains = lastMains.concat(c.plate.items.slice(0, 1).map((i) => i.id)).slice(-6);
      const loc = MENU.locations.find((l) => l.id === c.locId);
      const am = loc && E.activeMeal(loc, now());
      if (am) {
        const p = E.buildPlate(MENU, am.meal, E.mealTarget(state, now()), state.prefs, { seed, avoidIds: lastMains, kind: loc.kind });
        if (p) c.plate = p;
      }
      if (t.dataset.shuffle === pickId) drawPick(); else renderChat();
    } else if (t.dataset.add) {
      const r = MENU.recipes[t.dataset.add];
      if (!r) return;
      const e = E.logFood(state, now(), r, 1, t.dataset.loc);
      save();
      t.textContent = 'Added';
      setTimeout(() => { t.textContent = '+ Ate'; }, 900);
      say('bot', 'Logged ' + e.name + ': ' + e.cal + ' cal, ' + e.protein + 'g protein.\n' + leftLine());
      renderToday(); renderPick();
    } else if (t.dataset.remove) {
      const log = E.dayLog(state, now());
      const i = log.findIndex((e) => e.id === t.dataset.remove);
      if (i !== -1) log.splice(i, 1);
      save(); renderToday(); renderPick();
    } else if (t.dataset.say) {
      send(t.dataset.say);
    } else if (t.dataset.fill) {
      const inp = $('#chat-input');
      inp.value = t.dataset.fill;
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });
  $('#chat-form').addEventListener('submit', (ev) => { ev.preventDefault(); const v = $('#chat-input').value; $('#chat-input').value = ''; send(v); });
  $('#b-loc').addEventListener('change', fillMealSelect);
  $('#b-meal').addEventListener('change', renderBrowse);
  $('#b-search').addEventListener('input', renderBrowse);
  $('#open-settings').addEventListener('click', openSettings);
  $('#cancel-settings').addEventListener('click', () => $('#settings').close());
  $('#ai-provider').addEventListener('change', showKeyFields);
  $('#settings-form').addEventListener('submit', saveSettings);
  $('#clear-day').addEventListener('click', () => { E.dayLog(state, now()).length = 0; save(); $('#settings').close(); refreshAll(); say('bot', "Cleared today's log."); });

  // ---------- start ----------
  $('#subtitle').textContent = now().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  fillBrowseSelects();
  refreshAll();
  say('bot', "Hey, I'm Deacon Plate. Tell me what you ate or what you did at the gym and I'll keep track. Or just ask where to eat.");
  window.DeaconPlate = { state, send }; // handy for testing from the browser console
})();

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
  // Everything is saved in this browser only. Nothing about the person goes to a server.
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

  // ---------- motion ----------
  const calm = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return true; } };
  // Counts a number up or down to its new value (calories left on the dial).
  function countTo(el, from, to, ms) {
    if (!el) return;
    if (calm() || from === to || typeof requestAnimationFrame !== 'function') { el.textContent = fmt(Math.abs(to)); return; }
    const start = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(Math.abs(Math.round(from + (to - from) * e)));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // ---------- food icons (simple line drawings; the dining site has no photos) ----------
  const ICON_PATHS = {
    burger: '<path d="M5 11a7 5 0 0 1 14 0z"/><path d="M4 14h16"/><path d="M5 17h14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z"/>',
    pizza: '<path d="M12 21 3.5 6a14 14 0 0 1 17 0z"/><circle cx="10" cy="10" r="1.2"/><circle cx="14" cy="13" r="1.2"/><circle cx="12" cy="16.5" r="1"/>',
    bowl: '<path d="M3 11h18a9 9 0 0 1-18 0z"/><path d="M8 8c0-2 2-2 2-4M12 8c0-2 2-2 2-4"/>',
    salad: '<path d="M5 19C4 11 9 5 19 5c0 10-6 15-14 14z"/><path d="M5 19 14 10"/><path d="M10 14h-3M12 12V9"/>',
    egg: '<path d="M12 3c3.5 0 6 5 6 9a6 6 0 0 1-12 0c0-4 2.5-9 6-9z"/><circle cx="12" cy="13" r="2.2"/>',
    drumstick: '<path d="M14.5 4.5a5 5 0 0 1 4 6.5c-1 3-4.5 3.5-6.5 2.5l-3 3a2 2 0 1 1-2.5-2.5l3-3c-1-2-.5-5.5 2.5-6.5a5 5 0 0 1 2.5 0z"/>',
    soup: '<path d="M3 11h18a9 9 0 0 1-18 0z"/><path d="M7 4c1 1 1 2 0 3M11 4c1 1 1 2 0 3M15 4c1 1 1 2 0 3"/>',
    sandwich: '<path d="M3 9 12 4l9 5"/><path d="M3 9h18v3H3z"/><path d="M4 15h16"/><path d="M3 18h18"/>',
    fries: '<path d="M6 10h12l-2 10H8z"/><path d="M8 10V4M11 10V3M14 10V4M16.5 10V6"/>',
    fruit: '<circle cx="12" cy="14" r="6"/><path d="M12 8c0-2 1-4 3-5"/><path d="M12 8c-2-2-4-2-5-1"/>',
    cup: '<path d="M6 8h12l-1.5 12h-9z"/><path d="M5 8h14"/><path d="M12 8 14 3"/>',
    sweet: '<circle cx="12" cy="12" r="8"/><circle cx="9.5" cy="10" r="1"/><circle cx="14" cy="9.5" r="1"/><circle cx="13" cy="14.5" r="1"/><circle cx="9" cy="14" r="1"/>',
    fish: '<path d="M3 12c4-6 10-6 14 0-4 6-10 6-14 0z"/><path d="M17 12l4-3v6z"/><circle cx="8" cy="11" r="0.8"/>',
    plate: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4.5"/>',
  };
  const ICON_RULES = [
    ['pizza', /pizza|flatbread|calzone/], ['burger', /burger|patty|slider/], ['fries', /fries|tots|hash brown|potato wedge/],
    ['soup', /soup|chili|bisque|stew|gumbo/], ['fish', /salmon|cod|fish|tuna|shrimp|tilapia|mussel/],
    ['egg', /egg|omelet|frittata|pancake|waffle|french toast|biscuit|bagel|oats|granola|cereal|grits/],
    ['sandwich', /sandwich|wrap|hoagie|\bsub\b|quesadilla|cheesesteak|chimichanga|burrito|taco/],
    ['drumstick', /chicken|wings|nugget|strips|tender|turkey|pork|beef|steak|lamb|tofu|meatball|chorizo|sausage|bacon|ham\b|brisket/],
    ['salad', /salad|greens|kale|spinach|broccoli|vegetable|veggie|brussels|carrot|green bean|zucchini|slaw|romaine|cucumber|beets|cauliflower|peppers|onion|mushroom|asparagus|squash/],
    ['bowl', /rice|bowl|noodle|lo mein|pasta|penne|linguine|cavatappi|primavera|curry|quinoa|couscous|farro|grain|beans|risotto/],
    ['fruit', /fruit|apple|banana|berr|melon|grape|pineapple|orange|mango|yogurt|cottage cheese/],
    ['cup', /milk|juice|tea\b|coffee|lemonade|shake|smoothie|soda|beverage/],
    ['sweet', /cookie|brownie|cake|ice cream|dessert|pie\b|donut|muffin|oreo|skillet/],
  ];
  function iconFor(name, station) {
    // The dish name decides first; the station only breaks a tie.
    const pickBy = (txt) => { for (const [k, re] of ICON_RULES) if (re.test(txt)) return k; return null; };
    const k = pickBy(String(name).toLowerCase()) || pickBy(String(station).toLowerCase()) || 'plate';
    return '<span class="food-ico" aria-hidden="true"><svg viewBox="0 0 24 24">' + ICON_PATHS[k] + '</svg></span>';
  }

  // ---------- the day (black area at the top) ----------
  const ARC = 270.2; // length of the dial's half circle
  let lastOffset = ARC;
  let lastLeft = 0;
  let introDone = false;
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
      '<div class="dial-read"><b id="dial-num">' + fmt(Math.abs(lastLeft)) + '</b><span>calories ' + (t.left >= 0 ? 'left' : 'over') + ' of ' + fmt(t.budget) + '</span></div></div>' +
      '<div><div class="meters">' + meter('Protein', t.eaten.protein, state.goals.protein) + meter('Carbs', t.eaten.carbs, state.goals.carbs) + meter('Fat', t.eaten.fat, state.goals.fat) + '</div>' +
      '<div class="hero-foot"><div class="week" title="Last 7 days. Gold means you hit your protein goal.">' + week.map((d) => '<i class="' + (d.proteinHit ? 'hit' : d.logged ? 'logged' : '') + (d.today ? ' today' : '') + '">' + d.letter + '</i>').join('') + '</div>' +
      '<span>' + (hits ? 'Protein goal hit ' + hits + ' of the last 7 days. ' : '') + (t.burned ? 'Burned ' + fmt(t.burned) + ' in workouts, added to your budget.' : state.goalsSet ? 'Tell me about a workout and I add it to your budget.' : 'These are the standard label goals. Set your own in settings.') + '</span></div></div>';
    const fill = $('#today .fill');
    if (!introDone) { $('#today').classList.add('intro'); setTimeout(() => $('#today').classList.remove('intro'), 1600); }
    const go = () => { if (fill) fill.setAttribute('stroke-dashoffset', offset); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(go)); else go();
    countTo($('#dial-num'), lastLeft, t.left, introDone ? 600 : 1100);
    lastOffset = offset;
    lastLeft = t.left;
    introDone = true;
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
      const tm = E.placeTiming(l, now());
      const soon = tm && tm.minsLeft <= 45;
      const text = soon ? 'Closes in ' + tm.minsLeft + ' min' : st.text;
      return '<button class="place ' + st.state + (soon ? ' soon' : '') + (pickLoc === l.id ? ' on' : '') + '" data-place="' + esc(l.id) + '"' + (st.state === 'closed' ? ' disabled' : '') + '><span class="dot"></span><b>' + esc(l.name) + '</b><small>' + esc(text) + '</small>' +
        (tm ? '<span class="time-left" title="Time left before it closes"><i style="width:' + Math.round(tm.fracLeft * 100) + '%"></i></span>' : '') + '</button>';
    }).join('') + '</div>';
  }

  // ---------- Grubhub ----------
  // Wake's mobile ordering runs through Grubhub (dining.wfu.edu/home/mobile-ordering, read Dec 1, 2026).
  // Grubhub has no public ordering API, so this just opens Grubhub.
  const GRUBHUB = { zicks: true, shortys: true };
  const GRUBHUB_URL = 'https://www.grubhub.com/';
  const ghLink = (locId) => GRUBHUB[locId] ? '<a class="gh" href="' + GRUBHUB_URL + '" target="_blank" rel="noopener" title="Opens Grubhub. Pick Wake Forest University as your campus, then sign in with your WFU email."><i></i>Order on Grubhub</a>' : '';

  // ---------- tickets ----------
  function registerCard(c) { cardSeq += 1; const id = 'c' + cardSeq; cards[id] = c; return id; }

  function plateHTML(id, opts) {
    const c = cards[id];
    opts = opts || {};
    const just = c.justEaten;
    c.justEaten = false;
    const printing = !c.printed;
    c.printed = true;
    return '<div class="plate' + (opts.mini ? ' mini' : '') + (c.eaten ? ' eaten' : '') + (just ? ' just-eaten' : '') + (printing ? ' print' : '') + '">' +
      '<div class="stamp">Logged</div>' +
      '<h3>' + esc(c.title || c.locName) + '</h3>' +
      '<div class="where">' + (opts.top ? '<span class="tag top">Top pick</span>' : '') + (c.status === 'open' ? '<span class="tag open">Open now</span>' : c.status === 'later' ? '<span class="tag">Opens later</span>' : '') + esc(c.sub || '') + '</div><ul>' +
      c.plate.items.map((i, n) => '<li style="--n:' + n + '">' + iconFor(i.name, i.station || '') + '<span class="what">' + (i.servings !== 1 ? i.servings + ' x ' : '') + esc(i.name) + (i.station ? '<span class="st">' + esc(i.station) + (i.serving ? ', ' + esc(i.serving) + (i.servings !== 1 ? ' each' : '') : '') + '</span>' : '') + '</span><span class="lead"></span><span class="nums">' + i.cal + ' cal, ' + i.protein + 'g protein</span>' + (c.eaten ? '' : tasteButtons(i.name)) + '</li>').join('') +
      '</ul><div class="total"><b>' + fmt(c.plate.totals.cal) + ' cal</b><b>' + c.plate.totals.protein + 'g protein</b><span>' + c.plate.totals.carbs + 'g carbs, ' + c.plate.totals.fat + 'g fat</span></div>' +
      '<div class="actions"><button class="gold" data-eat="' + id + '"' + (c.eaten ? ' disabled' : '') + '>' + (c.eaten ? 'Logged' : 'I ate this') + '</button>' +
      (c.shuffle && !c.eaten ? '<button class="quiet dark" data-shuffle="' + id + '">Shuffle</button>' : '') + (!c.eaten && !opts.mini ? ghLink(c.locId) : '') + '</div></div>';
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
    $('#pick').innerHTML = head + '<div class="printer"><div class="slot" aria-hidden="true"></div>' + plateHTML(pickId, { top: !pickLoc }) + '</div>' + (target.note ? '<p class="note">' + esc(target.note) + '</p>' : '') +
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
      if (m.text || m.img || (m.notes && m.notes.length)) {
        const fresh = !m.shown;
        m.shown = true;
        html += '<div class="msg ' + m.who + (m.typing ? ' typing' : '') + (fresh ? ' in' : '') + '"' + (m.typing ? ' aria-label="Thinking"' : '') + '>' + (m.img ? '<img class="snap" src="' + m.img + '" alt="Your photo">' : '') + (m.typing ? '<span class="dots"><i></i><i></i><i></i></span>' : esc(m.text)) + (m.notes || []).map((n) => '<span class="logged' + (/^(Skipped|I need|Nothing)/.test(n) ? ' miss' : '') + '">' + esc(n) + '</span>').join('') + (m.pay && !m.payDone ? payButtons(m.pay, chat.indexOf(m)) : '') + '</div>';
      }
      if (m.cards && m.cards.length) html += '<div class="msg bot wide">' + m.cards.map((id, i) => plateHTML(id, { mini: true, top: m.rank && i === 0 })).join('') + '</div>';
      return html;
    }).join('');
    box.scrollTop = box.scrollHeight;
  }

  // After food from a retail place: ask how they paid, so the wallet stays right.
  function payButtons(where, i) {
    const w = state.wallet;
    const og = w && !(w.planId === 'forestry');
    return '<span class="pay" role="group" aria-label="How did you pay?">' + (og ? '<button data-pay="oldgold" data-msg="' + i + '" data-where="' + esc(where) + '">Used an Old Gold</button>' : '') +
      '<button data-pay="dollars" data-msg="' + i + '" data-where="' + esc(where) + '">Food Dollars</button><button data-pay="none" data-msg="' + i + '">Card or other</button></span>';
  }
  // Wallet bookkeeping after any food log. Returns {notes, pay}.
  function afterFood(locName) {
    const out = { notes: [], pay: '' };
    if (!state.wallet || !locName) return out;
    const sw = E.swipeForHall(state, now(), locName);
    if (sw) out.notes.push(sw);
    else if (!/^(the pit|north dining hall|off menu)$/i.test(locName)) out.pay = locName;
    if (sw) { save(); renderWallet(); }
    return out;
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
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'off';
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
        contents: turns.map((t) => ({ role: t.who === 'me' ? 'user' : 'model', parts: (t.image ? [{ inlineData: { mimeType: t.image.media_type, data: t.image.data } }] : []).concat([{ text: t.text }]) })),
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
      body: JSON.stringify({ model: chosen || DEFAULT_MODEL.claude, max_tokens: 1024, system: sys, messages: turns.map((t) => ({ role: t.who === 'me' ? 'user' : 'assistant', content: t.image ? [{ type: 'image', source: { type: 'base64', media_type: t.image.media_type, data: t.image.data } }, { type: 'text', text: t.text }] : t.text })) }),
    });
    if (!res.ok) throw await errorFrom(res);
    const data = await res.json();
    return (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  }

  // Recent conversation as alternating turns, starting with the student.
  function recentTurns() {
    const out = [];
    for (const m of chat.slice(-12)) {
      const text = [m.photo ? '[photo of my food]' : '', m.text].concat(m.notes || []).filter(Boolean).join(' ');
      if (!text || m.typing) continue;
      if (out.length && out[out.length - 1].who === m.who) out[out.length - 1].text += '\n' + text;
      else out.push({ who: m.who, text });
    }
    while (out.length && out[0].who !== 'me') out.shift();
    return out;
  }

  async function send(text, photo) {
    text = String(text || '').trim();
    if ((!text && !photo) || busy) return;
    busy = true;
    $('#send').disabled = true;
    say('me', text, photo ? { img: photo.url, photo: true } : null);
    let out;
    if (chatMode() !== 'off') {
      chat.push({ who: 'bot', text: 'Thinking...', typing: true });
      renderChat();
      try {
        const sys = E.buildSystemPrompt(state, MENU, now());
        const turns = recentTurns();
        if (photo && turns.length) turns[turns.length - 1].image = { media_type: 'image/jpeg', data: photo.data };
        const raw = await callAI(sys.text, turns);
        out = E.parseModelReply(raw);
        out.index = sys.index;
      } catch (e) {
        if (photo) out = { reply: (e.message || 'The AI could not be reached.') + ' I need the AI to read photos, so try again in a minute, or tap what you ate in Menus.', actions: [] };
        else {
          out = E.localBrain(text, state, MENU, now());
          out.reply = (e.message || 'The AI could not be reached.') + '\nUsing my built-in brain for now. ' + out.reply;
        }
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
        ? '\n' + c.locName + ': ' + c.plate.items.map((i) => (i.servings !== 1 ? i.servings + ' x ' : '') + i.name).join(', ') + ' (' + c.plate.totals.cal + ' cal, ' + c.plate.totals.protein + 'g protein). ' + (isPhone() ? 'The ticket is on the Today tab' : 'It is on the ticket') + ', with a shuffle button if you want something else.'
        : '\nEverything I track is closed for the rest of today.';
    }
    if (res.planDay) { openPlan(true); pickLine += isPhone() ? '\nYour plan for the rest of today is on the Today tab.' : '\nYour plan for the rest of today is up top.'; } else if (planOpen) renderPlan();
    const logged = (out.actions || []).some((a) => /^log_|undo/.test(a.type));
    // Food from a retail place: ask how they paid.
    let pay = '';
    if (state.wallet) {
      for (const a of out.actions || []) {
        const ref = a && a.type === 'log_food' && out.index && out.index[a.n];
        if (ref && !/^(the pit|north dining hall)$/i.test(ref.loc)) pay = ref.loc;
      }
      if ((out.actions || []).some((a) => a && a.type === 'spend')) { pay = ''; renderWallet(); }
    }
    say('bot', (out.reply || (res.notes.length ? 'Done.' : 'Okay.')) + pickLine + (logged ? '\n' + leftLine() : ''), { notes: res.notes, cards: cardIds, pay });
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
    let html = (loc.note ? '<p class="note">' + esc(loc.note) + '</p>' : '') + (GRUBHUB[loc.id] ? '<p class="note">' + ghLink(loc.id) + ' Skip the line: order ahead for pickup.</p>' : '');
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
    renderAccountBits();
    renderInstall();
    $('#settings').showModal();
  }
  function saveSettings() {
    const n = (id, lo, hi, fallback) => { const v = parseFloat($(id).value); return isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback; };
    const before = JSON.stringify(state.goals);
    state.goals = { cal: n('#g-cal', 800, 6000, state.goals.cal), protein: n('#g-protein', 10, 400, state.goals.protein), carbs: n('#g-carbs', 10, 900, state.goals.carbs), fat: n('#g-fat', 10, 400, state.goals.fat) };
    if (JSON.stringify(state.goals) !== before) state.goalsSet = true;
    state.mode = $('#s-mode').value;
    state.weightLb = parseFloat($('#s-weight').value) || null;
    state.prefs = { favPlaces: state.prefs.favPlaces || [], avoidPlaces: state.prefs.avoidPlaces || [], likes: state.prefs.likes || [], dislikes: state.prefs.dislikes || [], diet: $('#p-diet').value, noPork: $('#p-pork').checked, noGluten: $('#p-gluten').checked, avoid: $('#p-avoid').value.split(',').map((s) => s.trim()).filter(Boolean) };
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
  function refreshAll() { renderGreeting(); renderBanner(); renderToday(); renderPlaces(); renderPick(); renderTrends(); renderBrowse(); renderHint(); renderWallet(); }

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
      const paid = afterFood(c.locName);
      say('bot', 'Logged the ' + c.locName + ' plate: ' + c.plate.totals.cal + ' cal, ' + c.plate.totals.protein + 'g protein.\n' + leftLine(), { notes: paid.notes, pay: paid.pay });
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
        if (p) { c.plate = p; c.printed = false; }
      }
      if (t.dataset.shuffle === pickId) drawPick(); else renderChat();
    } else if (t.dataset.add) {
      const r = MENU.recipes[t.dataset.add];
      if (!r) return;
      const e = E.logFood(state, now(), r, 1, t.dataset.loc);
      save();
      t.textContent = 'Added';
      setTimeout(() => { t.textContent = '+ Ate'; }, 900);
      const paid = afterFood(t.dataset.loc);
      say('bot', 'Logged ' + e.name + ': ' + e.cal + ' cal, ' + e.protein + 'g protein.\n' + leftLine(), { notes: paid.notes, pay: paid.pay });
      renderToday(); renderPick();
    } else if (t.dataset.remove) {
      const log = E.dayLog(state, now());
      const i = log.findIndex((e) => e.id === t.dataset.remove);
      if (i !== -1) log.splice(i, 1);
      save(); renderToday(); renderPick();
    } else if (t.dataset.pay) {
      const m = chat[Number(t.dataset.msg)];
      if (m) m.payDone = true;
      if (t.dataset.pay === 'oldgold') { const n = E.spend(state, now(), 'oldgold', 1, t.dataset.where); save(); renderWallet(); say('bot', n + '.'); }
      else if (t.dataset.pay === 'dollars') {
        renderChat();
        const inp = $('#chat-input');
        inp.value = 'spent $ at ' + t.dataset.where;
        inp.focus();
        inp.setSelectionRange(7, 7);
      } else renderChat();
    } else if (t.dataset.w) {
      walletAction(t.dataset.w, t);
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

  // ---------- first-visit setup (saved on this device only) ----------

  // Wizard state (only while the setup screen is open)
  const ob = { step: 0, draft: null };
  const ALLERGENS = ['Milk', 'Eggs', 'Wheat', 'Soy', 'Peanuts', 'Tree Nuts', 'Fish', 'Shellfish', 'Sesame'];
  const placeList = () => MENU.locations.map((l) => ({ id: l.id, name: l.name }));

  function openSetup(step) {
    const p = state.profile || {};
    ob.draft = {
      name: p.name || '', age: p.age || '', heightFt: p.heightFt || '', heightIn: p.heightIn === 0 ? 0 : (p.heightIn || ''), weightLb: p.weightLb || '',
      sex: p.sex || '', activity: p.activity || '', bodyType: p.bodyType || '', goal: p.goal || '',
      calUrl: state.calUrl || '', diet: state.prefs.diet || 'any', noPork: !!state.prefs.noPork, noGluten: !!state.prefs.noGluten,
      avoid: (state.prefs.avoid || []).slice(), favPlaces: (state.prefs.favPlaces || []).slice(), avoidPlaces: (state.prefs.avoidPlaces || []).slice(),
    };
    ob.step = step || 0;
    $('#onboard').hidden = false;
    document.body.classList.add('setup-open');
    drawSetup();
  }
  function closeSetup() {
    $('#onboard').hidden = true;
    $('#onboard').innerHTML = '';
    document.body.classList.remove('setup-open');
  }

  const pick = (field, value, label, extra) => '<button type="button" class="opt' + (ob.draft[field] === value ? ' on' : '') + '" data-ob-set="' + field + '" data-ob-val="' + esc(value) + '" aria-pressed="' + (ob.draft[field] === value) + '"><b>' + esc(label) + '</b>' + (extra ? '<span>' + esc(extra) + '</span>' : '') + '</button>';
  const toggle = (field, value, label) => { const on = ob.draft[field].includes(value); return '<button type="button" class="chip-opt' + (on ? ' on' : '') + '" data-ob-toggle="' + field + '" data-ob-val="' + esc(value) + '" aria-pressed="' + on + '">' + esc(label) + '</button>'; };
  const STEPS = ['Welcome', 'About you', 'Your schedule', 'Food'];

  function goalPreview() {
    const d = ob.draft;
    const g = E.calcGoals({ age: +d.age, heightFt: +d.heightFt, heightIn: +d.heightIn || 0, weightLb: +d.weightLb, sex: d.sex, activity: d.activity, goal: d.goal });
    if (!g || !d.goal || !d.activity) return '<p class="hint">Fill these in and your daily goals show up here.</p>';
    return '<div class="goal-card"><p>Your daily goals</p><div class="goal-nums"><span><b>' + g.cal.toLocaleString('en-US') + '</b> calories</span><span><b>' + g.protein + 'g</b> protein</span><span><b>' + g.carbs + 'g</b> carbs</span><span><b>' + g.fat + 'g</b> fat</span></div>' +
      '<p class="hint">' + (d.goal === 'maintain' ? 'About what your body burns in a day.' : d.goal === 'cut' ? 'A bit under the ' + g.maintenance.toLocaleString('en-US') + ' calories your body burns, to lose fat slowly.' : 'A bit over the ' + g.maintenance.toLocaleString('en-US') + ' calories your body burns, to build muscle.') +
      (g.floored ? ' This is the lowest daily goal Deacon Plate will set.' : '') + ' Estimated with the Mifflin-St Jeor formula, not medical advice. You can change these anytime in settings.</p></div>';
  }

  function drawSetup() {
    const d = ob.draft;
    const dots = '<ol class="ob-steps" aria-label="Setup progress">' + STEPS.map((s, i) => '<li class="' + (i < ob.step ? 'done' : i === ob.step ? 'now' : '') + '"' + (i === ob.step ? ' aria-current="step"' : '') + '>' + s + '</li>').join('') + '</ol>';
    let body = '';
    if (ob.step === 0) {
      body = '<div class="ob-welcome"><div class="ob-brand"><span>D</span>eacon Plate</div>' +
        '<h1>Where to eat at Wake, what to get, and how it fits your day.</h1>' +
        '<p class="ob-lede">Answer a few questions and it builds your plates around your goals, your classes and what you like. It takes about a minute.</p>' +
        '<button class="gold big-btn" data-ob="next">Get started</button>' +
        '<p class="hint ob-private">Everything you enter stays on this device. Deacon Plate has no accounts and keeps nothing about you on a server.</p>' +
        '</div>';
    } else if (ob.step === 1) {
      body = '<h2>About you</h2><p class="ob-sub">Used only to estimate how much you should eat each day.</p>' +
        '<div class="ob-grid">' +
        '<label class="wide">Your name <input id="ob-name" type="text" autocomplete="name" value="' + esc(d.name) + '"></label>' +
        '<label>Age <input id="ob-age" type="number" inputmode="numeric" min="16" max="80" value="' + esc(d.age) + '"></label>' +
        '<label>Height <span class="pair"><input id="ob-ft" type="number" inputmode="numeric" min="4" max="7" value="' + esc(d.heightFt) + '" aria-label="Feet"><i>ft</i><input id="ob-in" type="number" inputmode="numeric" min="0" max="11" value="' + esc(d.heightIn) + '" aria-label="Inches"><i>in</i></span></label>' +
        '<label>Weight <span class="pair"><input id="ob-lb" type="number" inputmode="decimal" min="70" max="500" value="' + esc(d.weightLb) + '" aria-label="Pounds"><i>lb</i></span></label>' +
        '</div>' +
        '<h3>Sex</h3><div class="opts three">' + pick('sex', 'male', 'Male') + pick('sex', 'female', 'Female') + pick('sex', 'other', 'Prefer not to say') + '</div>' +
        '<h3>How active are you in a normal week?</h3><div class="opts four">' + pick('activity', 'sedentary', 'Mostly sitting', 'Class and studying') + pick('activity', 'light', 'Lightly active', 'Walk a lot, work out 1–2 days') + pick('activity', 'active', 'Active', 'Work out 3–5 days') + pick('activity', 'very', 'Very active', 'Hard training most days, or a varsity sport') + '</div>' +
        '<h3>Body type</h3><div class="opts four">' + pick('bodyType', 'lean', 'Lean') + pick('bodyType', 'average', 'Average') + pick('bodyType', 'athletic', 'Athletic') + pick('bodyType', 'heavier', 'Heavier') + '</div>' +
        '<h3>What are you going for?</h3><div class="opts three">' + pick('goal', 'cut', 'Cutting', 'Lose fat, keep muscle') + pick('goal', 'maintain', 'Maintaining', 'Stay where I am') + pick('goal', 'bulk', 'Bulking', 'Build muscle') + '</div>' +
        '<div id="ob-goals">' + goalPreview() + '</div>';
    } else if (ob.step === 2) {
      body = '<h2>Plan your whole day?</h2><p class="ob-sub">Link your Google Calendar and Deacon Plate fits your meals and a workout around your classes. You can skip this and add it later in settings.</p>' +
        '<ol class="ob-how"><li>Open Google Calendar on a computer and go to <b>Settings</b>.</li><li>On the left, click the calendar that has your classes.</li><li>Scroll to <b>Integrate calendar</b> and copy <b>Secret address in iCal format</b>.</li><li>Paste it here.</li></ol>' +
        '<label class="wide">Calendar link <input id="ob-cal" type="url" autocomplete="off" placeholder="https://calendar.google.com/calendar/ical/..." value="' + esc(d.calUrl) + '"></label>' +
        '<p class="hint">The link stays on this device. Deacon Plate reads your events to find free time and never changes your calendar. Don\'t share this link with anyone else.</p>';
    } else {
      body = '<h2>What do you like to eat?</h2>' +
        '<h3>Diet</h3><div class="opts three">' + pick('diet', 'any', 'No restriction') + pick('diet', 'vegetarian', 'Vegetarian') + pick('diet', 'vegan', 'Vegan') + '</div>' +
        '<div class="chips-wrap">' + '<button type="button" class="chip-opt' + (d.noPork ? ' on' : '') + '" data-ob-flag="noPork" aria-pressed="' + d.noPork + '">No pork</button><button type="button" class="chip-opt' + (d.noGluten ? ' on' : '') + '" data-ob-flag="noGluten" aria-pressed="' + d.noGluten + '">Made without gluten only</button></div>' +
        '<h3>Allergies</h3><div class="chips-wrap">' + ALLERGENS.map((a) => toggle('avoid', a.toLowerCase(), a)).join('') + '</div>' +
        '<p class="hint">Allergen info comes from the dining site and can be incomplete. With a serious allergy, always check with dining staff.</p>' +
        '<h3>Favorite places</h3><p class="hint">These get picked a bit more often.</p><div class="chips-wrap">' + placeList().map((l) => toggle('favPlaces', l.id, l.name)).join('') + '</div>' +
        '<h3>Places to skip</h3><p class="hint">Deacon Plate never sends you to these.</p><div class="chips-wrap">' + placeList().map((l) => toggle('avoidPlaces', l.id, l.name)).join('') + '</div>';
    }
    const nav = ob.step === 0 ? '' : '<div class="ob-nav"><button class="quiet dark" data-ob="back">Back</button><span class="spacer"></span>' +
      (ob.step === 2 ? '<button class="quiet dark" data-ob="skip">Skip for now</button>' : '') +
      '<button class="gold" data-ob="next">' + (ob.step === 3 ? "Let's eat" : 'Next') + '</button></div><p class="ob-err" id="ob-err" role="alert"></p>';
    $('#onboard').innerHTML = '<div class="ob-card' + (ob.step === 0 ? ' ob-first' : '') + '" role="dialog" aria-modal="true" aria-label="Set up Deacon Plate">' + dots + body + nav + '</div>';
    const first = $('#onboard input, #onboard .opt');
    if (first && ob.step > 0) first.focus({ preventScroll: true });
    $('#onboard').scrollTop = 0;
  }

  function readStepInputs() {
    const d = ob.draft;
    const v = (id) => ($(id) ? $(id).value.trim() : '');
    if (ob.step === 1) { d.name = v('#ob-name'); d.age = v('#ob-age'); d.heightFt = v('#ob-ft'); d.heightIn = v('#ob-in'); d.weightLb = v('#ob-lb'); }
    if (ob.step === 2) d.calUrl = v('#ob-cal');
  }
  function stepProblem() {
    const d = ob.draft;
    if (ob.step === 1) {
      if (!d.name) return 'Add your name.';
      if (!(+d.age >= 16 && +d.age <= 80)) return 'Add your age (16 to 80).';
      if (!(+d.heightFt >= 4 && +d.heightFt <= 7) || !(+d.heightIn >= 0 && +d.heightIn <= 11)) return 'Add your height in feet and inches.';
      if (!(+d.weightLb >= 70 && +d.weightLb <= 500)) return 'Add your weight in pounds.';
      if (!d.sex || !d.activity || !d.goal) return 'Pick an option for sex, activity and what you are going for.';
    }
    if (ob.step === 2 && d.calUrl && !/^(https:\/\/calendar\.google\.com\/calendar\/ical\/|webcal:\/\/calendar\.google\.com\/calendar\/ical\/).+\.ics$/i.test(d.calUrl)) return 'That doesn\'t look like the "Secret address in iCal format." It starts with https://calendar.google.com/calendar/ical/ and ends with .ics';
    return '';
  }
  function finishSetup() {
    const d = ob.draft;
    state.profile = Object.assign({}, state.profile || {}, { name: d.name, age: +d.age, heightFt: +d.heightFt, heightIn: +d.heightIn || 0, weightLb: +d.weightLb, sex: d.sex, activity: d.activity, bodyType: d.bodyType, goal: d.goal });
    const g = E.calcGoals(state.profile);
    if (g) { state.goals = { cal: g.cal, protein: g.protein, carbs: g.carbs, fat: g.fat }; state.goalsSet = true; }
    state.weightLb = +d.weightLb;
    state.mode = d.goal === 'cut' ? 'high-protein' : 'balanced';
    if (d.calUrl !== (state.calUrl || '')) calCache = null;
    state.calUrl = d.calUrl;
    state.prefs = Object.assign({}, state.prefs, { diet: d.diet, noPork: d.noPork, noGluten: d.noGluten, avoid: d.avoid, favPlaces: d.favPlaces, avoidPlaces: d.avoidPlaces });
    state.onboarded = true;
    save();
    closeSetup();
    refreshAll();
    const first = String(d.name).split(' ')[0];
    say('bot', 'All set, ' + first + '. Your goal is ' + state.goals.cal.toLocaleString('en-US') + ' calories and ' + state.goals.protein + 'g of protein a day. The ticket up top is what I would eat right now.' + (state.calUrl ? ' Tap "Plan my whole day" to fit meals around your classes.' : ''));
  }

  function renderAccountBits() {
    const box = $('#account-box');
    if (!box) return;
    const p = state.profile || {};
    box.innerHTML = '<p>' + (p.name ? esc(p.name) + ', ' : '') + 'your profile, goals and log are saved on this device only. Using another phone or laptop means setting up there too.</p>' +
      '<div id="install-box"></div>' +
      '<div class="row"><button type="button" class="quiet dark small" data-acct="edit">Edit my profile</button><button type="button" class="quiet dark small danger" data-acct="reset">Erase everything on this device</button></div>';
  }

  $('#onboard').addEventListener('click', (ev) => {
    const t = ev.target.closest('button');
    if (!t) return;
    const d = ob.draft;
    if (t.dataset.obSet) { readStepInputs(); d[t.dataset.obSet] = d[t.dataset.obSet] === t.dataset.obVal && t.dataset.obSet === 'bodyType' ? '' : t.dataset.obVal; drawSetup(); return; }
    if (t.dataset.obToggle) {
      const f = t.dataset.obToggle, v = t.dataset.obVal;
      d[f] = d[f].includes(v) ? d[f].filter((x) => x !== v) : d[f].concat(v);
      if (f === 'favPlaces') d.avoidPlaces = d.avoidPlaces.filter((x) => x !== v || !d.favPlaces.includes(v));
      if (f === 'avoidPlaces') d.favPlaces = d.favPlaces.filter((x) => x !== v || !d.avoidPlaces.includes(v));
      drawSetup(); return;
    }
    if (t.dataset.obFlag) { d[t.dataset.obFlag] = !d[t.dataset.obFlag]; drawSetup(); return; }
    const a = t.dataset.ob;
    if (!a) return;
    readStepInputs();
    if (a === 'back') { ob.step = Math.max(0, ob.step - 1); drawSetup(); return; }
    if (a === 'skip') { d.calUrl = ''; ob.step = 3; drawSetup(); return; }
    if (a === 'next') {
      const problem = stepProblem();
      if (problem) { $('#ob-err').textContent = problem; return; }
      if (ob.step === 3) finishSetup(); else { ob.step += 1; drawSetup(); }
    }
  });
  $('#onboard').addEventListener('input', (ev) => {
    if (ob.step !== 1 || !/^ob-(age|ft|in|lb)$/.test(ev.target.id)) return;
    readStepInputs();
    $('#ob-goals').innerHTML = goalPreview();
  });

  document.addEventListener('click', async (ev) => {
    const t = ev.target.closest('[data-acct]');
    if (!t) return;
    const what = t.dataset.acct;
    if (what === 'edit') { $('#settings').close(); openSetup(1); }
    if (what === 'reset' && window.confirm('Erase your profile, goals, likes and log from this device and start setup again? This cannot be undone.')) {
      try { localStorage.removeItem(STORE); } catch (e) { /* ignore */ }
      location.reload();
    }
  });

  // ---------- wallet: meal swipes and Food Dollars (saved on this device only) ----------
  const money = (n) => '$' + Number(n).toFixed(2);
  function renderWallet() {
    const box = $('#wallet');
    if (!box) return;
    const w = state.wallet;
    if (!w) {
      box.innerHTML = '<div class="wallet-head"><h2>Meal plan</h2></div><div class="wallet-empty"><p>Keep track of your meal swipes and Food Dollars. Enter your balance once and Deacon Plate counts a swipe each time you log a Pit or North meal, and warns you if you are on pace to run out.</p><button class="gold" data-w="setup">Set up my meal plan</button></div>';
      return;
    }
    const st = E.walletStatus(state, now());
    const plan = st.plan;
    const pct = (left, start) => start > 0 ? Math.max(0, Math.min(100, Math.round((left / start) * 100))) : 0;
    let cards = '';
    if (st.meals) {
      cards += '<div class="wcard"><div class="big">' + st.meals.left + '<small>' + (w.weekly ? 'swipes left this week' : 'meal swipes left') + '</small></div>' +
        (!w.weekly && st.meals.start ? '<div class="rail"><i style="width:' + pct(st.meals.left, st.meals.start) + '%"></i></div>' : '') +
        '<p>' + esc(st.meals.text) + '</p><div class="wbtns"><button class="small" data-w="swipe">Used a swipe</button></div></div>';
    }
    if (st.oldGolds) {
      cards += '<div class="wcard"><div class="big">' + st.oldGolds.left + '<small>Old Golds left</small></div>' +
        '<div class="rail"><i style="width:' + pct(st.oldGolds.left, st.oldGolds.start) + '%"></i></div>' +
        '<p>Combo meals at retail spots. They expire with your swipes.</p><div class="wbtns"><button class="small" data-w="oldgold">Used an Old Gold</button></div></div>';
    }
    cards += '<div class="wcard"><div class="big">' + money(w.dollars) + '<small>Food Dollars</small></div>' +
      (st.dollars.start ? '<div class="rail"><i style="width:' + pct(w.dollars, st.dollars.start) + '%"></i></div>' : '') +
      '<p>' + esc(st.dollars.text) + '</p><form data-w-spend><span>$</span><input type="number" min="0" step="0.01" inputmode="decimal" placeholder="9.50" aria-label="Amount spent"><button class="small" type="submit">Spent</button></form></div>';
    const recent = (w.log || []).slice(-4).reverse();
    const when = (t) => new Date(t).toLocaleDateString('en-US', { weekday: 'short' }) + ' ' + new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    box.innerHTML = '<div class="wallet-head"><h2>Meal plan' + (plan ? ': ' + esc(plan.name) : '') + '</h2><button class="quiet dark small" data-w="setup">Update balance</button></div>' +
      '<div class="wallet-grid">' + cards + '</div>' +
      st.warn.map((x) => '<p class="wwarn">' + esc(x) + '</p>').join('') +
      (recent.length ? '<ul class="wlog">' + recent.map((e) => '<li><span>' + (e.what === 'dollars' ? money(e.amt) + ' Food Dollars' : e.from === 'oldGolds' || e.what === 'oldgold' ? '1 Old Gold' : '1 swipe') + (e.where ? ' at ' + esc(e.where) : '') + ' <span class="meta">' + when(e.t) + '</span></span><button class="x" data-w="undo" data-id="' + esc(e.id) + '" aria-label="Undo">&times;</button></li>').join('') + '</ul>' : '') +
      '<p class="note">Your real balance is in your Google App Launcher under Deacon Dining. If the numbers drift, tap Update balance.</p>';
  }

  function walletAction(what, el) {
    if (what === 'setup') { openWalletSetup(); return; }
    if (what === 'swipe' || what === 'oldgold') {
      const n = E.spend(state, now(), what, 1, '');
      save(); renderWallet();
      if (n) toastLine(n);
    } else if (what === 'undo') {
      E.unspend(state, el.dataset.id);
      save(); renderWallet();
    }
  }
  function toastLine(text) { say('bot', text + '.'); }

  document.addEventListener('submit', (ev) => {
    const f = ev.target.closest('[data-w-spend]');
    if (!f) return;
    ev.preventDefault();
    const v = parseFloat(f.querySelector('input').value);
    if (!(v > 0)) return;
    const n = E.spend(state, now(), 'dollars', v, '');
    save(); renderWallet();
    if (n) toastLine(n);
  });

  function openWalletSetup() {
    const w = state.wallet;
    $('#wp-plan').innerHTML = E.PLANS.map((p) => '<option value="' + p.id + '">' + esc(p.name + (p.weekly ? ' (weekly)' : '') + ': ' + p.note + ', $' + p.dollars + ' Food Dollars') + '</option>').join('') + '<option value="">Not listed, or I\'ll type my own numbers</option>';
    $('#wp-plan').value = w ? w.planId : 'blackplus';
    const how = document.querySelector('input[name="wp-how"][value="left"]');
    how.checked = true;
    if (w) { $('#wp-meals').value = w.meals; $('#wp-og').value = w.oldGolds === null || w.oldGolds === undefined ? '' : w.oldGolds; $('#wp-dollars').value = w.dollars; $('#wp-weekly').checked = !!w.weekly; }
    else fillPlanNumbers();
    $('#wp-stop').hidden = !w;
    $('#wp-err').textContent = '';
    syncWalletForm();
    $('#wallet-dlg').showModal();
  }
  function fillPlanNumbers() {
    const p = E.planById($('#wp-plan').value);
    if (!p) return;
    $('#wp-meals').value = p.meals; $('#wp-og').value = p.oldGolds || ''; $('#wp-dollars').value = p.dollars;
  }
  function syncWalletForm() {
    const p = E.planById($('#wp-plan').value);
    const fresh = p && document.querySelector('input[name="wp-how"]:checked').value === 'fresh';
    $('#wp-how').hidden = !p;
    $('#wp-nums').hidden = !!fresh;
    $('#wp-og-wrap').hidden = !(p && p.oldGolds);
    $('#wp-weekly-wrap').hidden = !!p;
    const weekly = p ? p.weekly : $('#wp-weekly').checked;
    $('#wp-meals-label').textContent = weekly ? 'Swipes left this week' : 'Meal swipes left';
  }
  $('#wp-plan').addEventListener('change', () => { fillPlanNumbers(); syncWalletForm(); });
  $('#wallet-form').addEventListener('change', syncWalletForm);
  $('#wp-cancel').addEventListener('click', () => $('#wallet-dlg').close());
  $('#wp-stop').addEventListener('click', () => { delete state.wallet; save(); $('#wallet-dlg').close(); renderWallet(); });
  $('#wallet-form').addEventListener('submit', (ev) => {
    const planId = $('#wp-plan').value;
    const fresh = !!E.planById(planId) && document.querySelector('input[name="wp-how"]:checked').value === 'fresh';
    const meals = $('#wp-meals').value, dollars = $('#wp-dollars').value;
    if (!fresh && (meals === '' || dollars === '' || +meals < 0 || +dollars < 0)) { ev.preventDefault(); $('#wp-err').textContent = 'Enter how many swipes and Food Dollars you have left. Use 0 if none.'; return; }
    E.setupWallet(state, now(), { planId, fresh, meals, oldGolds: $('#wp-og').value, dollars, weekly: $('#wp-weekly').checked });
    save();
    renderWallet();
  });

  // ---------- photo logging ----------
  // The photo is shrunk on the phone, sent to the AI with this one message, and not saved anywhere.
  const PHOTO_LIMIT = 15;
  // Older relays drop the photo, so check that this one can see pictures before sending any.
  let relayPhotos = null;
  async function relayHasPhotos() {
    if (relayPhotos !== null) return relayPhotos;
    try { const r = await fetch(RELAY_URL, { method: 'GET' }); relayPhotos = !!(r.ok && (await r.json()).photos); } catch (e) { relayPhotos = false; }
    return relayPhotos;
  }
  function photosToday() { const k = E.dayKey(now()); return state.photoDay && state.photoDay.k === k ? state.photoDay.n : 0; }
  function shrinkPhoto(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const max = 1024;
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        const dataUrl = c.toDataURL('image/jpeg', 0.8);
        resolve({ url: dataUrl, data: dataUrl.split(',')[1] });
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file could not be opened as a photo.')); };
      img.src = url;
    });
  }
  $('#photo-input').addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    if (chatMode() === 'off') { say('bot', 'Photo logging needs the AI chat, which is off right now. Tap what you ate in Menus instead.'); return; }
    if (chatMode() === 'relay' && !(await relayHasPhotos())) { say('bot', "Photo logging turns on once Deacon Plate's relay is updated. For now, tell me what you ate in words."); return; }
    if (photosToday() >= PHOTO_LIMIT) { say('bot', "That's " + PHOTO_LIMIT + ' photos today, the daily limit. Tell me what you ate in words, or tap it in Menus.'); return; }
    let photo;
    try { photo = await shrinkPhoto(file); } catch (e) { say('bot', e.message); return; }
    state.photoDay = { k: E.dayKey(now()), n: photosToday() + 1 };
    save();
    const caption = $('#chat-input').value.trim();
    $('#chat-input').value = '';
    send(caption || 'What is on my plate? Match it to the menu.', photo);
  });

  // ---------- phone: tabs, home screen app, offline ----------
  function setTab(tab) {
    if (tab === 'me') { openSettings(); return; }
    document.body.dataset.tab = tab;
    document.querySelectorAll('#tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    window.scrollTo(0, 0);
    if (tab === 'chat') { const box = $('#messages'); box.scrollTop = box.scrollHeight; }
  }
  document.body.dataset.tab = 'today';
  $('#tabbar').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-tab]'); if (b) setTab(b.dataset.tab); });
  const isPhone = () => window.matchMedia && window.matchMedia('(max-width: 640px)').matches;

  let installEvent = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; renderInstall(); });
  function renderInstall() {
    const box = $('#install-box');
    if (!box) return;
    const standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    box.innerHTML = standalone ? '<p>Deacon Plate is on your home screen.</p>'
      : installEvent ? '<p>Add Deacon Plate to your home screen so it opens like an app.</p><button type="button" class="quiet dark small" id="install-btn">Add to home screen</button>'
      : ios ? '<p>To add it to your home screen: in Safari, tap the Share button, then <b>Add to Home Screen</b>.</p>'
      : '<p>On a phone, use your browser menu and choose <b>Add to Home screen</b> or <b>Install app</b>.</p>';
    const btn = $('#install-btn');
    if (btn) btn.addEventListener('click', async () => { installEvent.prompt(); await installEvent.userChoice; installEvent = null; renderInstall(); });
  }
  function renderOffline() {
    if (!navigator.onLine) { const b = $('#banner'); if (b && !b.querySelector('.offline')) b.insertAdjacentHTML('afterbegin', '<div class="banner offline">You are offline. Showing the last menu saved on this device. Chat uses the built-in brain until you reconnect.</div>'); }
    else renderBanner();
  }
  window.addEventListener('online', renderOffline);
  window.addEventListener('offline', renderOffline);
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => { /* app still works without it */ }); });
  }

  // ---------- start ----------
  function renderGreeting() {
    const h = now().getHours();
    const part = h < 5 ? 'Late night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    const first = state.profile && state.profile.name ? String(state.profile.name).split(' ')[0] : '';
    $('#subtitle').innerHTML = '<b>' + esc(part + (first ? ', ' + first : '')) + '</b><span>' + esc(now().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })) + '</span>';
  }
  renderGreeting();
  fillBrowseSelects();
  refreshAll();
  const firstName = state.profile && state.profile.name ? String(state.profile.name).split(' ')[0] : '';
  say('bot', (firstName ? 'Hey ' + firstName + '. ' : "Hey, I'm Deacon Plate. ") + "Tell me what you ate or what you did at the gym and I'll keep track. Or just ask where to eat.");
  if (!state.onboarded) openSetup(0);
  renderOffline();
  window.DeaconPlate = { state, send }; // handy for testing from the browser console
})();

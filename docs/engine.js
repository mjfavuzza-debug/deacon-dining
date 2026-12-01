// Deacon Plate: the thinking part. No page code in here, so it can be tested on its own.
(function (root) {
  'use strict';

  // ---------- time ----------
  const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

  function parseClock(s) {
    const m = String(s).trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/);
    if (!m) return null;
    let h = parseInt(m[1], 10) % 12;
    if (m[3] === 'pm') h += 12;
    return h * 60 + parseInt(m[2] || '0', 10);
  }

  // "4:30pm-9pm" -> {start: 990, end: 1260}. An end at or before the start means past midnight.
  function parseHours(str) {
    const parts = String(str || '').split(/\s*[-–]\s*/);
    if (parts.length !== 2) return null;
    const start = parseClock(parts[0]);
    let end = parseClock(parts[1]);
    if (start === null || end === null) return null;
    if (end <= start) end += 24 * 60;
    return { start, end };
  }

  // Retail tabs are named for days, like "Sun - Wed". Returns the weekdays covered, or null.
  function parseDays(name) {
    const m = String(name || '').toUpperCase().match(/^(SUN|MON|TUE|WED|THU|FRI|SAT)[A-Z]*\s*[-–]\s*(SUN|MON|TUE|WED|THU|FRI|SAT)[A-Z]*$/);
    if (!m) {
      const one = String(name || '').toUpperCase().match(/^(SUN|MON|TUE|WED|THU|FRI|SAT)[A-Z]*$/);
      return one ? [DAYS.indexOf(one[1])] : null;
    }
    const a = DAYS.indexOf(m[1]);
    const b = DAYS.indexOf(m[2]);
    const out = [];
    for (let d = a; ; d = (d + 1) % 7) { out.push(d); if (d === b) break; }
    return out;
  }

  // 'open' | 'later' | 'done' | 'unknown' (no hours published) | 'off' (not today)
  function mealStatus(meal, now) {
    const days = parseDays(meal.name);
    if (days && !days.includes(now.getDay())) return 'off';
    const h = parseHours(meal.hours);
    if (!h) return 'unknown';
    const mins = now.getHours() * 60 + now.getMinutes();
    if (mins < h.start) return 'later';
    if (mins < h.end) return 'open';
    return 'done';
  }

  // The meal to plan around at this location: open now, else the next one today, else null.
  function activeMeal(loc, now) {
    const meals = loc.meals || [];
    let later = null;
    let unknown = null;
    for (const meal of meals) {
      const st = mealStatus(meal, now);
      if (st === 'open') return { meal, status: 'open' };
      if (st === 'later' && !later) later = meal;
      if (st === 'unknown' && !unknown) unknown = meal;
    }
    if (later) return { meal: later, status: 'later' };
    if (unknown) return { meal: unknown, status: 'unknown' };
    return null;
  }

  function mealLabel(loc, meal) {
    if (loc.kind === 'hall') return meal.name + (meal.hours ? ' (' + meal.hours + ')' : '');
    return meal.hours ? 'open ' + meal.hours : 'menu';
  }

  function fmtClock(mins) {
    mins = ((mins % 1440) + 1440) % 1440;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return ((h + 11) % 12 + 1) + (m ? ':' + String(m).padStart(2, '0') : '') + (h < 12 ? 'am' : 'pm');
  }

  // One line for the place strip: {state: 'open'|'later'|'closed'|'unknown', text}
  function placeStatus(loc, now) {
    if (loc.noMenu) return { state: 'closed', text: 'No menu posted today' };
    const am = activeMeal(loc, now);
    if (!am) return { state: 'closed', text: 'Closed for today' };
    const h = parseHours(am.meal.hours);
    const label = loc.kind === 'hall' ? am.meal.name + ' ' : '';
    if (am.status === 'open') return { state: 'open', text: (label + 'until ' + fmtClock(h.end)).replace(/^u/, 'U') };
    if (am.status === 'later') return { state: 'later', text: label ? label + 'at ' + fmtClock(h.start) : 'Opens ' + fmtClock(h.start) };
    return { state: 'unknown', text: 'Check posted hours' };
  }

  // How much of the current meal is left: { minsLeft, fracLeft } while open, else null.
  function placeTiming(loc, now) {
    const am = activeMeal(loc, now);
    if (!am || am.status !== 'open') return null;
    const h = parseHours(am.meal.hours);
    if (!h) return null;
    const mins = now.getHours() * 60 + now.getMinutes();
    return { minsLeft: h.end - mins, fracLeft: Math.max(0, Math.min(1, (h.end - mins) / (h.end - h.start))) };
  }

  // ---------- food ----------
  const EXTRA_STATION = /topping|add-?\s?ins|sauce|dressing|select breads|bagel|cereal|self serve|condiment|additions|top it off|beverage|drink|spreads|build your own pizza/i;
  // Build-your-own lines in the dining halls: fine as a protein, odd as an automatic side.
  const COMPONENT_STATION = /omelet|yogurt|deli|produce market|performance dining|pastabilities|choose your|build a bowl|veggie burger/i;
  const TREAT = /bakery|dessert|cookie|brownie|cake|ice cream|milkshake|pie\b|donut|pastry|muffin|lemonade/i;
  const CONDIMENT = /\b(mayo|mayonnaise|sauce|dressing|ketchup|mustard|syrup|butter|jam|oil|gravy|crema|salsa|aioli|vinaigrette|preserves|marmalade|honey|nutella|cream cheese|sour cream|guacamole|queso)\b|^(shredded|sliced|grated|diced) .*cheese|cheese crumbles/i;
  const VEG = /broccoli|green bean|spinach|salad|vegetable|veggie|carrot|squash|zucchini|brussels|asparagus|kale|cauliflower|\bpeas\b|greens|cucumber|tomato|cabbage|mushroom|fruit|edamame|bok choy/i;

  // like: true = thumbs up, false = thumbs down, null = clear
  function setTaste(prefs, name, like) {
    prefs.likes = (prefs.likes || []).filter((n) => n !== name);
    prefs.dislikes = (prefs.dislikes || []).filter((n) => n !== name);
    if (like === true) prefs.likes.push(name);
    if (like === false) prefs.dislikes.push(name);
    prefs.likes = prefs.likes.slice(-60);
    prefs.dislikes = prefs.dislikes.slice(-60);
  }

  function okForPrefs(r, prefs) {
    prefs = prefs || {};
    if ((prefs.dislikes || []).includes(r.name)) return false;
    const tags = r.tags || [];
    if (prefs.diet === 'vegan' && !tags.includes('vegan')) return false;
    if (prefs.diet === 'vegetarian' && !tags.includes('vegetarian') && !tags.includes('vegan')) return false;
    if (prefs.noGluten && !tags.includes('made_without_gluten')) return false;
    if (prefs.noPork && (tags.includes('pork') || /pork|bacon|ham\b|sausage|pepperoni/i.test(r.name))) return false;
    const al = (r.allergens || '').toLowerCase();
    for (const a of prefs.avoid || []) {
      if (a && al.includes(String(a).toLowerCase().replace(/s$/, ''))) return false;
    }
    return true;
  }

  function role(r, stationName, kind) {
    if (r.cal === null || r.cal === undefined) return 'extra';
    if (r.flag) return 'extra'; // numbers on the dining site do not add up, so never auto-pick it
    if (TREAT.test(stationName) || TREAT.test(r.name)) return 'treat';
    if (EXTRA_STATION.test(stationName)) return 'extra';
    if (/build your own|acai bowl/i.test(stationName)) return 'extra'; // single ingredients (a slice of bread, a cup of spinach), not a plate
    if (CONDIMENT.test(r.name)) return 'extra';
    if ((r.protein || 0) >= 12 && r.cal >= 100) return 'main';
    if (kind === 'hall' && COMPONENT_STATION.test(stationName)) return 'extra';
    if (kind === 'hall' && /\b(roll|bun|bread|bagel|wrap|tortilla|crust)\b/i.test(r.name)) return 'extra';
    if (r.cal >= 40 && r.cal <= 450) return VEG.test(r.name) ? 'veg' : 'side';
    if (r.cal > 450) return 'main';
    return 'extra';
  }

  // Every item in a meal, flattened, with its station and role.
  function mealItems(menu, meal, prefs, kind) {
    const out = [];
    const seen = {};
    for (const st of meal.stations || []) {
      for (const id of st.items) {
        const r = menu.recipes[id];
        if (!r || seen[id]) continue;
        seen[id] = true;
        if (!okForPrefs(r, prefs)) continue;
        out.push({ id, r, station: st.name, role: role(r, st.name, kind) });
      }
    }
    return out;
  }

  function addTotals(t, r, servings) {
    t.cal += (r.cal || 0) * servings;
    t.protein += (r.protein || 0) * servings;
    t.carbs += (r.carbs || 0) * servings;
    t.fat += (r.fat || 0) * servings;
    return t;
  }
  function zero() { return { cal: 0, protein: 0, carbs: 0, fat: 0 }; }
  function round(t) { return { cal: Math.round(t.cal), protein: Math.round(t.protein), carbs: Math.round(t.carbs), fat: Math.round(t.fat) }; }

  function rng(seed) {
    let a = (seed >>> 0) || 1;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sameKind(name) {
    const m = String(name).toLowerCase().match(/soup|bisque|chili|stew|bagel|muffin|croissant|sandwich|wrap|smoothie|latte|coffee/);
    if (!m) return '';
    return /soup|bisque|chili|stew/.test(m[0]) ? 'soup' : /sandwich|wrap/.test(m[0]) ? 'sandwich' : m[0];
  }

  // Put together a plate close to the target. Tries many combinations and keeps the best.
  // target: {cal, protein}. opts: {seed, avoidIds}
  function buildPlate(menu, meal, target, prefs, opts) {
    opts = opts || {};
    const items = mealItems(menu, meal, prefs, opts.kind);
    const avoid = new Set(opts.avoidIds || []);
    const ADDIN = /choose your protein|proteins & more greens|dairy & protein|produce market/i;
    const PROTEIN_WORD = /tofu|chicken|beef|pork|turkey|fish|salmon|cod|shrimp|steak|sausage|egg|tempeh|seitan|chick'n|lamb|ham\b|burger/i;
    let mains = items.filter((i) => i.role === 'main' && !(opts.kind === 'hall' && ADDIN.test(i.station) && !/grilled chicken breast/i.test(i.r.name)));
    // A side is a side: no second protein dish next to the entrée.
    const sides = items.filter((i) => i.role === 'side' && !((i.r.protein || 0) >= 7 && PROTEIN_WORD.test(i.r.name)));
    const vegs = items.filter((i) => i.role === 'veg');
    if (!mains.length) mains = sides.concat(vegs).sort((a, b) => (b.r.protein || 0) - (a.r.protein || 0)).slice(0, 8);
    if (!mains.length) return null;
    const freshMains = mains.filter((m) => !avoid.has(m.id));
    const pool = freshMains.length ? freshMains : mains;
    const rand = rng(opts.seed || 1);
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];
    const all = items; // every item in this meal that fits the person's preferences, with its role
    const likes = new Set((prefs && prefs.likes) || []);
    const NO_DOUBLE = /patty|nugget|sandwich|burger|biscuit|wrap|quesadilla|flatbread|chimichanga|hoagie|dog|potato|salad|bowl|platter|wings|cheesesteak/i;
    const buns = all.filter((i) => /\b(bun|roll)\b/i.test(i.r.name) && i.r.cal <= 250);

    // Build-your-own lines (La Sabrosa, the Pit's bowl station): base + protein + a couple of toppings.
    const BASE_ST = /choose your base|build a bowl|greens & grains/i;
    const BASE_NAME = /rice|quinoa|farro|grits|potato|greens|romaine|tortilla|bulgur|couscous|noodle/i;
    const bases = all.filter((i) => BASE_ST.test(i.station) && BASE_NAME.test(i.r.name) && i.r.cal >= 10 && i.r.cal <= 320 && !/chips|shell/i.test(i.r.name));
    const proteins = all.filter((i) => (/choose your protein|proteins/i.test(i.station) || BASE_ST.test(i.station)) && (i.r.protein || 0) >= 12 && !i.r.flag);
    const toppings = all.filter((i) => /topping|top it off|additions|choose your toppings|greens|beans/i.test(i.station + ' ' + i.r.name) && i.r.cal > 0 && i.r.cal <= 160 && !/dressing|vinaigrette|sauce|oil|granola|crouton|fried onion|cranberr|goldfish/i.test(i.r.name) && !BASE_NAME.test(i.r.name));
    const canBowl = bases.length && proteins.length && toppings.length;

    function plateTotals(chosen) { const t = zero(); chosen.forEach((c) => addTotals(t, c.item.r, c.servings)); return t; }
    function score(chosen, kind) {
      const t = plateTotals(chosen);
      const calMiss = Math.abs(t.cal - target.cal) / Math.max(target.cal, 1);
      const proteinHit = Math.min(t.protein / Math.max(target.protein, 1), 1.4);
      const stations = new Set(chosen.map((c) => c.item.station)).size;
      let sc = -1.2 * calMiss + (target.proteinWeight || 0.8) * proteinHit;
      if (chosen.some((c) => c.item.role === 'veg')) sc += 0.12;
      if (kind === 'bowl') sc += 0.08; // a built bowl is how people actually eat there
      sc -= Math.max(0, stations - 3) * 0.08; // walking to five stations is not a plate
      if (t.cal > target.cal * 1.15) sc -= 0.4;
      for (const c of chosen) if (likes.has(c.item.r.name)) sc += 0.18;
      return { sc, t };
    }

    let best = null;
    for (let n = 0; n < 600; n++) {
      let chosen;
      let kind = 'plate';
      if (canBowl && rand() < 0.45) {
        kind = 'bowl';
        const base = pick(bases);
        const area = base.station.split(/\s+[-–]\s+/)[0].toLowerCase();
        let ps = proteins.filter((x) => opts.kind !== 'hall' || x.station.toLowerCase().startsWith(area) || x.station === base.station);
        if (!ps.length) continue;
        const fresh = ps.filter((x) => !avoid.has(x.id));
        const p = pick(fresh.length ? fresh : ps);
        chosen = [{ id: p.id, servings: !NO_DOUBLE.test(p.r.name) && p.r.cal * 2 <= target.cal * 0.6 && rand() < 0.4 ? 2 : 1, item: p }, { id: base.id, servings: 1, item: base }];
        const tops = toppings.filter((x) => opts.kind !== 'hall' || x.station.toLowerCase().startsWith(area) || /top it off|handcrafted/i.test(x.station) === /build a bowl/i.test(base.station) && /top it off|handcrafted/i.test(x.station));
        if (!tops.length) continue;
        const nTop = 1 + Math.floor(rand() * 3);
        for (let k = 0; k < nTop; k++) { const tp = pick(tops); if (!chosen.some((c) => c.id === tp.id || c.item.r.name === tp.r.name)) chosen.push({ id: tp.id, servings: 1, item: tp }); }
      } else {
        const main = likes.size && rand() < 0.35 && pool.some((m) => likes.has(m.r.name)) ? pick(pool.filter((m) => likes.has(m.r.name))) : pick(pool);
        chosen = [{ id: main.id, servings: 1, item: main }];
        if (!NO_DOUBLE.test(main.r.name) && main.r.cal * 2 <= target.cal * 0.7 && rand() < 0.5) chosen[0].servings = 2;
        if (/patty/i.test(main.r.name) && buns.length) { const b = buns.find((x) => /hamburger|burger/i.test(x.r.name)) || buns[0]; chosen.push({ id: b.id, servings: 1, item: b }); }
        if (vegs.length && rand() < 0.85) {
          const v = pick(vegs);
          if (v.id !== main.id && v.r.name !== main.r.name && !(sameKind(v.r.name) && sameKind(v.r.name) === sameKind(main.r.name))) chosen.push({ id: v.id, servings: 1, item: v });
        }
        const nSides = sides.length ? (rand() < 0.75 ? 1 : 0) + (rand() < 0.2 ? 1 : 0) : 0;
        for (let k = 0; k < nSides; k++) {
          const sd = pick(sides);
          // One soup, one bagel: two of the same kind of thing is not a plate.
          if (!chosen.some((c) => c.id === sd.id || c.item.r.name === sd.r.name || (sameKind(c.item.r.name) && sameKind(c.item.r.name) === sameKind(sd.r.name)))) chosen.push({ id: sd.id, servings: 1, item: sd });
        }
      }
      const { sc, t } = score(chosen, kind);
      if (!best || sc > best.score) best = { score: sc, chosen, totals: t, kind };
    }
    return {
      items: best.chosen.map((c) => ({ id: c.id, servings: c.servings, name: c.item.r.name, station: c.item.station, serving: c.item.r.serving, cal: Math.round(c.item.r.cal * c.servings), protein: Math.round((c.item.r.protein || 0) * c.servings) })),
      totals: round(best.totals),
      score: best.score,
      kind: best.kind,
    };
  }

  // ---------- goals from a profile ----------
  // Mifflin-St Jeor resting energy, times an activity factor, then adjusted for the goal.
  // Floors keep a cut from going too low. Numbers are estimates, not medical advice.
  const ACTIVITY = { sedentary: 1.2, light: 1.375, active: 1.55, very: 1.725 };
  function calcGoals(p) {
    const kg = (p.weightLb || 0) * 0.4536;
    const cm = ((p.heightFt || 0) * 12 + (p.heightIn || 0)) * 2.54;
    const age = p.age || 19;
    if (!(kg > 25 && cm > 100)) return null;
    const sexAdj = p.sex === 'male' ? 5 : p.sex === 'female' ? -161 : -78;
    const bmr = 10 * kg + 6.25 * cm - 5 * age + sexAdj;
    const tdee = bmr * (ACTIVITY[p.activity] || 1.375);
    let cal = tdee;
    if (p.goal === 'cut') cal = tdee - Math.min(500, tdee * 0.15);
    if (p.goal === 'bulk') cal = tdee + Math.min(350, tdee * 0.1);
    const floor = p.sex === 'male' ? 1500 : p.sex === 'female' ? 1200 : 1350;
    cal = Math.max(floor, Math.round(cal / 50) * 50);
    const perLb = p.goal === 'cut' ? 0.9 : p.goal === 'bulk' ? 0.8 : 0.7;
    const protein = Math.min(220, Math.round((p.weightLb * perLb) / 5) * 5);
    const fat = Math.round((cal * 0.28) / 9);
    const carbs = Math.max(50, Math.round((cal - protein * 4 - fat * 9) / 4));
    return { cal, protein, carbs, fat, maintenance: Math.round(tdee / 50) * 50, floored: cal === floor };
  }

  // ---------- the day ----------
  const DEFAULT_GOALS = { cal: 2000, protein: 50, carbs: 275, fat: 78 }; // the reference values printed on US nutrition labels

  function dayKey(now) {
    const p = (n) => String(n).padStart(2, '0');
    return now.getFullYear() + '-' + p(now.getMonth() + 1) + '-' + p(now.getDate());
  }

  function newState() {
    return { calUrl: '', workoutPlan: { on: true, name: 'Lifting', min: 60 }, goals: Object.assign({}, DEFAULT_GOALS), goalsSet: false, mode: 'balanced', prefs: { diet: 'any', noPork: false, noGluten: false, avoid: [], likes: [], dislikes: [], favPlaces: [], avoidPlaces: [] }, weightLb: null, days: {}, ai: { provider: 'relay', key: '', model: '' } };
  }

  function dayLog(state, now) {
    const k = dayKey(now);
    if (!state.days[k]) state.days[k] = { log: [] };
    return state.days[k].log;
  }

  function dayTotals(state, now) {
    const eaten = zero();
    let burned = 0;
    for (const e of dayLog(state, now)) {
      if (e.type === 'food') { eaten.cal += e.cal; eaten.protein += e.protein; eaten.carbs += e.carbs; eaten.fat += e.fat; }
      if (e.type === 'exercise') burned += e.cal;
    }
    const budget = state.goals.cal + burned;
    return { eaten: round(eaten), burned: Math.round(burned), budget: Math.round(budget), left: Math.round(budget - eaten.cal), proteinLeft: Math.round(state.goals.protein - eaten.protein) };
  }

  function mealsLeft(now) {
    const mins = now.getHours() * 60 + now.getMinutes();
    if (mins < 11 * 60) return 3;
    if (mins < 16 * 60 + 30) return 2;
    return 1;
  }

  // What the next meal should aim for, given what is left today.
  function mealTarget(state, now) {
    const t = dayTotals(state, now);
    const n = mealsLeft(now);
    let cal = t.left / n;
    let note = '';
    if (cal < 350) { cal = 350; note = 'You are close to your calorie goal for today, so this is a lighter plate.'; }
    if (cal > 900) cal = 900;
    let protein = Math.max(20, t.proteinLeft / n);
    let proteinWeight = 0.8;
    if (state.mode === 'high-protein') { protein = Math.max(protein, 40); proteinWeight = 1.4; }
    if (state.mode === 'lighter') cal = Math.max(350, cal * 0.8);
    return { cal: Math.round(cal), protein: Math.round(protein), proteinWeight, note };
  }

  // Best plate at every place that is open (or opening later today), best first.
  function rankLocations(menu, state, now, opts) {
    opts = opts || {};
    const target = opts.target || mealTarget(state, now);
    const out = [];
    for (const loc of menu.locations) {
      if (opts.only && opts.only !== loc.id) continue;
      if (!opts.only && (state.prefs.avoidPlaces || []).includes(loc.id)) continue;
      const am = activeMeal(loc, now);
      if (!am) continue;
      const plate = buildPlate(menu, am.meal, target, state.prefs, { seed: (opts.seed || 1) + loc.id.length * 7, avoidIds: opts.avoidIds, kind: loc.kind });
      if (!plate) continue;
      let score = plate.score;
      if (am.status === 'open') score += 1; // somewhere you can eat now beats a better plate later
      if (loc.kind !== 'hall') score -= 0.1;
      if (loc.kind === 'cafe') score -= 0.2; // coffee shops: fine for a quick bite, rarely the best meal
      if ((state.prefs.favPlaces || []).includes(loc.id)) score += 0.25;
      out.push({ loc, meal: am.meal, status: am.status, plate, score, target });
    }
    out.sort((a, b) => b.score - a.score);
    return out;
  }

  // The last seven days, oldest first, for the week row.
  function weekSummary(state, now) {
    const out = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, 12);
      const day = state.days[dayKey(d)];
      const log = (day && day.log) || [];
      let protein = 0;
      let cal = 0;
      for (const e of log) if (e.type === 'food') { protein += e.protein; cal += e.cal; }
      out.push({ letter: 'SMTWTFS'[d.getDay()], today: i === 0, logged: log.length > 0, proteinHit: protein >= state.goals.protein, cal: Math.round(cal) });
    }
    return out;
  }

  // ---------- trends across saved days ----------
  const HALL_IDS = ['pit', 'north'];
  const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayOfWeek = (key) => new Date(key + 'T12:00:00').getDay();

  // Walk every dining hall main dish in the history: fn(dayKey, locId, mealName, station, dish)
  function eachHallMain(history, fn) {
    for (const [dk, day] of Object.entries(history.days || {})) {
      for (const locId of HALL_IDS) {
        const meals = day[locId];
        if (!meals) continue;
        for (const [mealName, stations] of Object.entries(meals)) {
          for (const [stName, ids] of stations) {
            for (const i of ids) {
              const d = history.dishes[i];
              const r = { name: d[0], cal: d[1], protein: d[2], carbs: d[3], fat: d[4], tags: d[5] ? d[5].split(',') : [], flag: !!d[6] };
              if (role(r, stName, 'hall') === 'main') fn(dk, locId, mealName, stName, r);
            }
          }
        }
      }
    }
  }

  function menuTrends(history, todayKey) {
    if (!history || !history.days) return null;
    const dayKeys = Object.keys(history.days).sort();
    const pastKeys = dayKeys.filter((k) => k < todayKey);
    let records = 0;
    for (const day of Object.values(history.days)) for (const meals of Object.values(day)) for (const st of Object.values(meals)) for (const [, ids] of st) records += ids.length;

    // Which hall has more high-protein dinner mains (25 g or more), day by day.
    const perDay = {};
    const seen = {}; // dish name -> Set of day keys (dining halls only)
    const where = {};
    eachHallMain(history, (dk, loc, meal, st, r) => {
      if (!seen[r.name]) { seen[r.name] = new Set(); where[r.name] = new Set(); }
      seen[r.name].add(dk);
      where[r.name].add(loc);
      if (meal !== 'Dinner' || r.protein < 25) return;
      perDay[dk] = perDay[dk] || { pit: new Set(), north: new Set() };
      perDay[dk][loc].add(r.name);
    });
    const proteinDays = Object.keys(perDay).sort().filter((k) => history.days[k].pit && history.days[k].north && history.days[k].pit.Dinner && history.days[k].north.Dinner)
      .map((k) => ({ day: k, pit: perDay[k].pit.size, north: perDay[k].north.size }));
    const wins = { pit: 0, north: 0, tie: 0 };
    proteinDays.forEach((d) => { wins[d.pit > d.north ? 'pit' : d.north > d.pit ? 'north' : 'tie'] += 1; });

    // Dishes that keep coming back, and dishes tied to one weekday.
    const names = Object.keys(seen);
    const counted = names.map((n) => ({ name: n, days: seen[n].size, where: [...where[n]] }));
    const regulars = counted.filter((d) => d.days >= 3 && d.days < dayKeys.length).sort((a, b) => b.days - a.days).slice(0, 5);
    const everyDay = counted.filter((d) => d.days >= dayKeys.length - 1).length;
    const weekly = [];
    for (const n of names) {
      const ds = [...seen[n]];
      if (ds.length < 2) continue;
      const w = new Set(ds.map(dayOfWeek));
      if (w.size === 1) weekly.push({ name: n, weekday: WEEKDAY[[...w][0]], times: ds.length });
    }
    weekly.sort((a, b) => b.times - a.times || a.name.localeCompare(b.name));

    // New today: mains on today's hall menus that never showed up before.
    const fresh = [];
    if (history.days[todayKey] && pastKeys.length) {
      for (const n of names) {
        const ds = seen[n];
        if (ds.has(todayKey) && ds.size === 1) fresh.push(n);
      }
    }

    // Best protein for the calories, among dishes that recur.
    const lean = [];
    const dishSeen = new Set();
    eachHallMain(history, (dk, loc, meal, st, r) => {
      if (dishSeen.has(r.name) || r.flag || r.cal < 120) return;
      dishSeen.add(r.name);
      lean.push({ name: r.name, protein: r.protein, cal: r.cal, per100: Math.round((r.protein / r.cal) * 1000) / 10, days: seen[r.name].size });
    });
    lean.sort((a, b) => b.per100 - a.per100);

    return {
      from: dayKeys[0], to: dayKeys[dayKeys.length - 1], days: dayKeys.length, records, dishes: history.dishes.length,
      proteinDays, wins, regulars, everyDay, weekly: weekly.slice(0, 4), fresh: fresh.slice(0, 6),
      lean: lean.filter((d) => d.days >= 2).slice(0, 3),
    };
  }

  // ---------- plan the whole day ----------
  const SLOTS = [
    { name: 'Breakfast', from: 7 * 60, to: 11 * 60, ideal: 8 * 60 + 30, share: 0.25 },
    { name: 'Lunch', from: 11 * 60, to: 15 * 60, ideal: 12 * 60 + 30, share: 0.35 },
    { name: 'Dinner', from: 16 * 60 + 30, to: 21 * 60, ideal: 18 * 60 + 30, share: 0.4 },
  ];
  const MEAL_MIN = 40;

  function overlaps(a0, a1, blocks) { return blocks.some((b) => a0 < b.end && b.start < a1); }
  function atMinute(now, mins) { return new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(mins / 60), mins % 60); }

  // busy: [{start, end, title}] in minutes. opts: {workout: true|false, workoutName, workoutMin, seed}
  function planDay(menu, state, now, busy, opts) {
    opts = opts || {};
    busy = (busy || []).slice();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const log = dayLog(state, now);
    const notes = [];
    const eatenIn = (slot) => log.filter((e) => e.type === 'food').filter((e) => { const d = new Date(e.t); const m = d.getHours() * 60 + d.getMinutes(); return m >= slot.from - 60 && m < slot.to + 60; }).reduce((t, e) => t + e.cal, 0);
    const slots = SLOTS.filter((sl) => sl.to - 20 > nowMin && eatenIn(sl) < 250);
    const taken = busy.slice();

    // 1. A time for each meal: the free 40 minutes closest to the usual time.
    const meals = [];
    for (const sl of slots) {
      let best = null;
      const startFrom = Math.max(sl.from, Math.ceil((nowMin + 5) / 15) * 15);
      for (let t = startFrom; t + MEAL_MIN <= sl.to + 30; t += 15) {
        if (overlaps(t, t + MEAL_MIN, taken)) continue;
        const d = Math.abs(t - sl.ideal);
        if (!best || d < best.d) best = { t, d };
      }
      if (!best) {
        for (let t = startFrom; t + 20 <= sl.to; t += 5) if (!overlaps(t, t + 20, taken)) { best = { t, d: 0, quick: true }; break; }
      }
      if (!best) { notes.push('No free time for ' + sl.name.toLowerCase() + ' between classes. Grab something to go.'); continue; }
      const m = { slot: sl, start: best.t, end: best.t + (best.quick ? 20 : MEAL_MIN), quick: !!best.quick };
      meals.push(m);
      taken.push(m);
    }

    // 2. A workout: a free hour, at least 75 minutes after eating and 45 before the next meal, ideally late afternoon.
    let workout = null;
    const alreadyMoved = log.some((e) => e.type === 'exercise');
    const wMin = opts.workoutMin || 60;
    if (opts.workout !== false && !alreadyMoved) {
      const eatTimes = meals.map((m) => m.start).concat(log.filter((e) => e.type === 'food').map((e) => { const d = new Date(e.t); return d.getHours() * 60 + d.getMinutes(); }));
      let best = null;
      for (let t = Math.max(7 * 60, Math.ceil((nowMin + 10) / 15) * 15); t + wMin <= 21 * 60 + 30; t += 15) {
        if (overlaps(t - 10, t + wMin + 10, taken)) continue;
        const sinceMeal = Math.min(...eatTimes.filter((x) => x <= t).map((x) => t - x), 999);
        const untilMeal = Math.min(...meals.map((m) => m.start).filter((x) => x >= t + wMin).map((x) => x - (t + wMin)), 999);
        if (sinceMeal < 75 || untilMeal < 45) continue;
        const d = Math.abs(t - 16 * 60);
        if (!best || d < best.d) best = { t, d };
      }
      if (best) {
        const name = opts.workoutName || 'Lifting';
        workout = { start: best.t, end: best.t + wMin, name, burn: estimateBurn(name, wMin, state.weightLb) };
        taken.push(workout);
      } else notes.push('No free hour for a workout today.');
    }

    // 3. Food for each meal: split what is left of today's goals, leaning toward protein after the workout.
    const t = dayTotals(state, now);
    const calLeft = t.left + (workout ? workout.burn : 0);
    const shareSum = meals.reduce((a, m) => a + m.slot.share, 0) || 1;
    let seed = opts.seed || 1;
    const planned = zero();
    for (const m of meals) {
      const after = workout && m.start >= workout.end;
      const cal = Math.round(Math.min(1100, Math.max(m.quick ? 250 : 350, calLeft * (m.slot.share / shareSum))));
      const protein = Math.round(Math.max(20, (t.proteinLeft * (m.slot.share / shareSum)) + (after ? 10 : 0)));
      const target = { cal, protein, proteinWeight: after || state.mode === 'high-protein' ? 1.4 : 0.8 };
      const when = atMinute(now, m.start + 5);
      const ranked = rankLocations(menu, state, when, { seed: seed++, target }).filter((r) => r.status === 'open');
      if (!ranked.length) { notes.push('Nothing I track is open for ' + m.slot.name.toLowerCase() + ' at that time.'); continue; }
      m.loc = ranked[0].loc;
      m.meal = ranked[0].meal;
      m.plate = ranked[0].plate;
      m.target = target;
      m.afterWorkout = !!after;
      addTotals(planned, { cal: m.plate.totals.cal, protein: m.plate.totals.protein, carbs: m.plate.totals.carbs, fat: m.plate.totals.fat }, 1);
    }

    const items = busy.map((b) => ({ type: 'busy', start: b.start, end: b.end, title: b.title }))
      .concat(meals.filter((m) => m.plate).map((m) => ({ type: 'meal', start: m.start, end: m.end, title: m.slot.name, quick: m.quick, loc: m.loc, meal: m.meal, plate: m.plate, target: m.target, afterWorkout: m.afterWorkout })))
      .concat(workout ? [{ type: 'workout', start: workout.start, end: workout.end, title: workout.name, burn: workout.burn }] : [])
      .filter((x) => x.end > nowMin)
      .sort((a, b) => a.start - b.start);
    return {
      items, notes,
      totals: { eaten: t.eaten.cal + Math.round(planned.cal), goal: state.goals.cal + t.burned + (workout ? workout.burn : 0), protein: t.eaten.protein + Math.round(planned.protein), proteinGoal: state.goals.protein },
    };
  }

  // ---------- exercise ----------
  const MET = [
    [/run|jog|sprint/i, 9.8], [/lift|weights|gym|strength/i, 5], [/basketball|hoop/i, 7], [/soccer|football/i, 8],
    [/walk/i, 3.5], [/bike|cycl|spin/i, 7.5], [/swim/i, 7], [/tennis|pickleball/i, 6.5], [/golf/i, 4.5],
    [/yoga|stretch/i, 2.8], [/hike/i, 6], [/row/i, 7], [/stair|elliptical|cardio|hiit/i, 8],
  ];
  function estimateBurn(activity, minutes, weightLb) {
    let met = 5;
    for (const [re, v] of MET) if (re.test(activity || '')) { met = v; break; }
    const kg = (weightLb || 160) * 0.4536;
    return Math.round(met * kg * (minutes / 60));
  }


  // ---------- meal swipes and Food Dollars ----------
  // Wake Forest 2026-27 plans, per semester, from dining.wfu.edu/home/meal-plans (read Dec 1, 2026).
  // meals: total swipes (Old Golds come out of the same count) or, for weekly plans, swipes per week.
  // oldGolds: a separate Old Gold count (Base only). Update this list each summer.
  const PLANS = [
    { id: 'freedom', name: 'Freedom', weekly: true, meals: 21, dollars: 400, note: '21 swipes a week, Old Golds included' },
    { id: 'forestry', name: 'Forestry', weekly: true, meals: 21, dollars: 100, note: '21 dining hall swipes a week, no Old Golds' },
    { id: 'blackplus', name: 'Black Plus', meals: 220, dollars: 300, note: '220 swipes, each one usable as an Old Gold' },
    { id: 'base', name: 'Base', meals: 115, oldGolds: 70, dollars: 250, note: '115 meal swipes plus 70 Old Golds' },
    { id: 'gold', name: 'Gold', meals: 150, dollars: 750, note: '150 swipes, up to 40 as Old Golds' },
    { id: 'screamin', name: "Screamin'", meals: 110, dollars: 325, note: '110 swipes, up to 35 as Old Golds' },
    { id: 'apartment', name: 'Apartment Style', meals: 60, dollars: 300, note: '60 swipes, up to 20 as Old Golds' },
    { id: 'commuter', name: 'Commuter', meals: 35, dollars: 250, note: '35 swipes, up to 10 as Old Golds' },
  ];
  // Swipes expire at the end of each term. Food Dollars roll from fall to spring and expire at the end of spring.
  const TERMS = [
    { name: 'fall', start: '2026-08-18', end: '2026-12-15' },
    { name: 'spring', start: '2027-01-09', end: '2027-05-05' },
  ];
  const HALL_NAMES = /^(the pit|north dining hall)$/i;
  const dayNum = (k) => Math.floor(Date.parse(k + 'T12:00:00Z') / 86400000);

  function termFor(now) {
    const k = dayNum(dayKey(now));
    return TERMS.find((t) => k <= dayNum(t.end)) || null;
  }
  function planById(id) { return PLANS.find((p) => p.id === id) || null; }
  // The last Thursday on or before this day (weekly plans reload Thursday mornings).
  function weekStart(now) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() - ((d.getDay() - 4 + 7) % 7));
    return dayKey(d);
  }

  // setup: {planId, fresh, meals, oldGolds, dollars, weekly}
  function setupWallet(state, now, setup) {
    const plan = planById(setup.planId);
    const num = (v) => { const n = parseFloat(v); return isFinite(n) && n >= 0 ? n : 0; };
    const w = {
      planId: plan ? plan.id : '',
      weekly: plan ? !!plan.weekly : !!setup.weekly,
      meals: setup.fresh && plan ? plan.meals : Math.round(num(setup.meals)),
      oldGolds: plan && plan.oldGolds ? (setup.fresh ? plan.oldGolds : Math.round(num(setup.oldGolds))) : null,
      dollars: setup.fresh && plan ? plan.dollars : Math.round(num(setup.dollars) * 100) / 100,
      setDay: dayKey(now),
      week: weekStart(now),
      log: [],
    };
    w.startMeals = w.meals; w.startOldGolds = w.oldGolds; w.startDollars = w.dollars;
    state.wallet = w;
    return w;
  }

  // Weekly plans start over each Thursday.
  function refreshWallet(state, now) {
    const w = state.wallet;
    if (!w || !w.weekly) return;
    const ws = weekStart(now);
    if (w.week !== ws) {
      const plan = planById(w.planId);
      w.meals = plan ? plan.meals : (w.startMeals || 21);
      w.week = ws;
    }
  }

  // what: 'swipe' | 'oldgold' | 'dollars'. Returns a short note, or '' if there is no wallet.
  function spend(state, now, what, amount, where) {
    const w = state.wallet;
    if (!w) return '';
    refreshWallet(state, now);
    const entry = { id: uid(), t: now.getTime(), what, where: where || '' };
    if (what === 'dollars') {
      const amt = Math.round(Math.max(0, parseFloat(amount) || 0) * 100) / 100;
      if (!amt) return '';
      entry.amt = amt;
      w.dollars = Math.round((w.dollars - amt) * 100) / 100;
      w.log.push(entry);
      return 'Took $' + amt.toFixed(2) + ' off your Food Dollars ($' + w.dollars.toFixed(2) + ' left)';
    }
    if (what === 'oldgold' && w.oldGolds !== null && w.oldGolds !== undefined) {
      w.oldGolds -= 1;
      entry.from = 'oldGolds';
      w.log.push(entry);
      return 'Used 1 Old Gold (' + w.oldGolds + ' left)';
    }
    w.meals -= 1;
    entry.from = 'meals';
    w.log.push(entry);
    w.log = w.log.slice(-200);
    return 'Used 1 ' + (what === 'oldgold' ? 'Old Gold swipe' : 'meal swipe') + ' (' + w.meals + (w.weekly ? ' left this week' : ' left') + ')';
  }

  function unspend(state, id) {
    const w = state.wallet;
    if (!w) return false;
    const i = w.log.findIndex((e) => e.id === id);
    if (i === -1) return false;
    const e = w.log[i];
    if (e.what === 'dollars') w.dollars = Math.round((w.dollars + e.amt) * 100) / 100;
    else if (e.from === 'oldGolds') w.oldGolds += 1;
    else w.meals += 1;
    w.log.splice(i, 1);
    return true;
  }

  // A dining hall meal uses one swipe, once per visit (not once per dish).
  function swipeForHall(state, now, locName) {
    const w = state.wallet;
    if (!w || !HALL_NAMES.test(String(locName || ''))) return '';
    const recent = w.log.some((e) => e.what === 'swipe' && e.where === locName && now.getTime() - e.t < 2 * 3600000);
    if (recent) return '';
    return spend(state, now, 'swipe', 1, locName);
  }

  // Pace: are they on track to run out early, or to leave swipes unused?
  function walletStatus(state, now) {
    const w = state.wallet;
    if (!w) return null;
    refreshWallet(state, now);
    const term = termFor(now);
    const today = dayNum(dayKey(now));
    const plan = planById(w.planId);
    const out = { plan, term, lines: [], warn: [] };
    const since = Math.max(0, today - dayNum(w.setDay));
    if (!term) { out.lines.push('Add your balances again when the next semester starts.'); return out; }
    const termStart = dayNum(term.start);
    const daysLeft = Math.max(0, dayNum(term.end) - Math.max(today, termStart) + 1);
    const endLabel = new Date(term.end + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    out.daysLeft = daysLeft;
    out.endLabel = endLabel;
    const between = today < termStart;
    if (w.weekly) {
      out.meals = { left: w.meals, text: w.meals + ' left this week. They reset Thursday morning.' };
    } else {
      const weeks = Math.max(1, daysLeft / 7);
      const raw = w.meals / weeks;
      const perWeek = raw >= 3 ? Math.round(raw) : Math.round(raw * 10) / 10;
      const used = (w.startMeals || 0) - w.meals;
      let text = between ? 'Your swipes start ' + new Date(term.start + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + '.' : 'About ' + perWeek + ' a week uses them all by ' + endLabel + ', when they expire.';
      if (!between && since >= 3 && used > 0) {
        const rate = used / since; // per day
        const runOutIn = w.meals / rate;
        if (runOutIn < daysLeft - 2) {
          const d = new Date(now.getTime() + runOutIn * 86400000);
          out.warn.push('At your pace your swipes run out around ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', before they expire ' + endLabel + '.');
        } else if (since >= 7 && w.meals - rate * daysLeft >= 10) {
          out.warn.push('At your pace about ' + Math.round(w.meals - rate * daysLeft) + ' swipes go unused when they expire ' + endLabel + '. Use spares on Old Gold combos or bring a friend.');
        }
      }
      out.meals = { left: w.meals, start: w.startMeals, text };
      if (w.oldGolds !== null && w.oldGolds !== undefined) out.oldGolds = { left: w.oldGolds, start: w.startOldGolds };
    }
    // Food Dollars last the school year. In the fall, the spring semester adds the plan's dollars again.
    const yearEnd = TERMS[TERMS.length - 1];
    const dLeftYear = Math.max(1, dayNum(yearEnd.end) - today + 1);
    const springAdds = term.name === 'fall' && plan ? plan.dollars : 0;
    const spentD = (w.startDollars || 0) - w.dollars;
    let dText = '$' + w.dollars.toFixed(2) + ' left' + (springAdds ? ', plus $' + springAdds + ' more when spring starts' : '') + '. They last until May 5.';
    if (since >= 3 && spentD > 0) {
      const rate = spentD / since;
      const runOut = (w.dollars + springAdds) / rate;
      if (runOut < dLeftYear - 7) {
        const d = new Date(now.getTime() + runOut * 86400000);
        out.warn.push('At your pace your Food Dollars run out around ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined }) + '. That is about $' + rate.toFixed(2) + ' a day.');
      }
    }
    out.dollars = { left: w.dollars, start: w.startDollars, springAdds, text: dText };
    return out;
  }

  // ---------- actions (what the chat can do to your day) ----------
  let idCounter = 0;
  function uid() { idCounter += 1; return Date.now().toString(36) + '-' + idCounter; }

  function logFood(state, now, r, servings, locName) {
    const s = servings > 0 ? servings : 1;
    const e = { id: uid(), t: now.getTime(), type: 'food', name: r.name, loc: locName || '', servings: s, cal: Math.round((r.cal || 0) * s), protein: Math.round((r.protein || 0) * s), carbs: Math.round((r.carbs || 0) * s), fat: Math.round((r.fat || 0) * s) };
    dayLog(state, now).push(e);
    return e;
  }

  // actions: list from the AI or the built-in brain. index: number -> {id, loc} map for menu references.
  // Returns {notes: [text], plates: [plate cards], recommend: bool}
  function applyActions(state, actions, menu, now, index) {
    const res = { notes: [], plates: [], recommend: false };
    const num = (v) => (typeof v === 'number' && isFinite(v) ? v : parseFloat(v) || 0);
    for (const a of actions || []) {
      if (!a || !a.type) continue;
      if (a.type === 'log_food') {
        const ref = index && index[a.n];
        const r = ref && menu.recipes[ref.id];
        if (!r) { res.notes.push('Skipped one item I could not match to the menu.'); continue; }
        const e = logFood(state, now, r, num(a.servings) || 1, ref.loc);
        res.notes.push('Logged ' + e.name + (e.servings !== 1 ? ' x' + e.servings : '') + ': ' + e.cal + ' cal, ' + e.protein + 'g protein');
        const sw = swipeForHall(state, now, ref.loc);
        if (sw) res.notes.push(sw);
      } else if (a.type === 'log_custom') {
        const e = logFood(state, now, { name: String(a.name || 'Food').slice(0, 80), cal: num(a.cal), protein: num(a.protein), carbs: num(a.carbs), fat: num(a.fat) }, 1, 'off menu');
        e.est = true;
        res.notes.push('Logged ' + e.name + ' (estimate): ' + e.cal + ' cal, ' + e.protein + 'g protein');
      } else if (a.type === 'log_exercise') {
        const minutes = num(a.minutes);
        let cal = num(a.calories);
        let est = false;
        if (!cal && minutes) { cal = estimateBurn(a.name, minutes, state.weightLb); est = true; }
        if (!cal) { res.notes.push('I need either calories burned or how many minutes for that workout.'); continue; }
        dayLog(state, now).push({ id: uid(), t: now.getTime(), type: 'exercise', name: String(a.name || 'Workout').slice(0, 60), minutes, cal: Math.round(cal), est });
        res.notes.push('Logged ' + (a.name || 'workout') + ': ' + Math.round(cal) + ' cal burned' + (est ? ' (rough estimate)' : ''));
      } else if (a.type === 'set_goals') {
        for (const k of ['cal', 'protein', 'carbs', 'fat']) if (num(a[k]) > 0) state.goals[k] = Math.round(num(a[k]));
        state.goalsSet = true;
        res.notes.push('Goals set: ' + state.goals.cal + ' cal, ' + state.goals.protein + 'g protein');
      } else if (a.type === 'set_mode') {
        if (['balanced', 'high-protein', 'lighter'].includes(a.mode)) { state.mode = a.mode; res.notes.push('Plate style: ' + a.mode.replace('-', ' ')); }
      } else if (a.type === 'taste') {
        const ref = index && index[a.n];
        const r = ref && menu.recipes[ref.id];
        const name = r ? r.name : String(a.name || '').slice(0, 80);
        if (!name) continue;
        setTaste(state.prefs, name, a.like === true ? true : a.like === false ? false : null);
        res.notes.push(a.like === false ? "Won't suggest " + name + ' again' : a.like === true ? 'Saved ' + name + ' as a favorite' : 'Cleared ' + name);
      } else if (a.type === 'set_prefs') {
        if (['any', 'vegetarian', 'vegan'].includes(a.diet)) state.prefs.diet = a.diet;
        if (typeof a.noPork === 'boolean') state.prefs.noPork = a.noPork;
        if (typeof a.noGluten === 'boolean') state.prefs.noGluten = a.noGluten;
        if (Array.isArray(a.avoid)) state.prefs.avoid = a.avoid.map(String).slice(0, 10);
        res.notes.push('Food preferences updated.');
      } else if (a.type === 'undo') {
        const log = dayLog(state, now);
        const gone = log.pop();
        res.notes.push(gone ? 'Removed ' + gone.name + '.' : 'Nothing to undo.');
      } else if (a.type === 'suggest_plate') {
        const items = [];
        const t = zero();
        let locName = '';
        for (const it of a.items || []) {
          const ref = index && index[it.n];
          const r = ref && menu.recipes[ref.id];
          if (!r) continue;
          const s = num(it.servings) || 1;
          locName = ref.loc;
          addTotals(t, r, s);
          items.push({ id: ref.id, servings: s, name: r.name, station: ref.station || '', serving: r.serving, cal: Math.round(r.cal * s), protein: Math.round((r.protein || 0) * s) });
        }
        if (items.length) res.plates.push({ locName, title: a.title || '', plate: { items, totals: round(t) } });
      } else if (a.type === 'spend') {
        if (!state.wallet) { res.notes.push('Nothing to update. Set up your meal plan in the Wallet first.'); continue; }
        const what = ['swipe', 'oldgold', 'dollars'].includes(a.what) ? a.what : 'dollars';
        const note = spend(state, now, what, what === 'dollars' ? num(a.amount) : 1, String(a.place || '').slice(0, 40));
        if (note) res.notes.push(note); else res.notes.push('Skipped: I need a dollar amount.');
      } else if (a.type === 'plan_day') {
        res.planDay = true;
      } else if (a.type === 'recommend') {
        res.recommend = a.loc || true;
      }
    }
    return res;
  }

  // ---------- the AI prompt ----------
  // Lists what is being served and numbers each item so the AI can point at it.
  function buildMenuContext(menu, now, prefs) {
    const index = {};
    const lines = [];
    let n = 0;
    for (const loc of menu.locations) {
      const am = activeMeal(loc, now);
      if (!am) { lines.push('## ' + loc.name + ' [' + loc.id + ']: closed for the rest of today'); continue; }
      lines.push('## ' + loc.name + ' [' + loc.id + '], ' + loc.where + ': ' + mealLabel(loc, am.meal) + (am.status === 'open' ? ', OPEN NOW' : am.status === 'later' ? ', opens later today' : ''));
      for (const it of mealItems(menu, am.meal, prefs)) {
        n += 1;
        index[n] = { id: it.id, loc: loc.name, station: it.station };
        const r = it.r;
        lines.push(n + '|' + r.name + '|' + it.station + '|' + (r.serving || '') + '|' + r.cal + '|' + (r.protein || 0) + '|' + (r.carbs || 0) + '|' + (r.fat || 0));
      }
    }
    return { text: lines.join('\n'), index };
  }

  function buildSystemPrompt(state, menu, now) {
    const t = dayTotals(state, now);
    const target = mealTarget(state, now);
    const ctx = buildMenuContext(menu, now, state.prefs);
    const log = dayLog(state, now).map((e) => (e.type === 'food' ? '- ate ' + e.name + ' (' + e.cal + ' cal, ' + e.protein + 'g protein)' : '- ' + e.name + ', burned ' + e.cal + ' cal')).join('\n') || '- nothing logged yet';
    const text = [
      'You are Deacon Plate, a friendly dining and fitness sidekick for a Wake Forest student. You do the tracking and planning so the student does as little work as possible.',
      'It is ' + now.toLocaleString('en-US', { weekday: 'long', hour: 'numeric', minute: '2-digit' }) + '. Menu date: ' + menu.date + '.',
      'Daily goals: ' + state.goals.cal + ' cal, ' + state.goals.protein + 'g protein, ' + state.goals.carbs + 'g carbs, ' + state.goals.fat + 'g fat.' + (state.goalsSet ? '' : ' (These are the default label values. The student has not set personal goals yet.)'),
      'Plate style: ' + state.mode + '. Food preferences: ' + JSON.stringify({ diet: state.prefs.diet, noPork: state.prefs.noPork, noGluten: state.prefs.noGluten, avoid: state.prefs.avoid }) + '.',
      'Favorite places: ' + ((state.prefs.favPlaces || []).join(', ') || 'none') + '. Places they want to avoid (never suggest): ' + ((state.prefs.avoidPlaces || []).join(', ') || 'none') + '.' + (state.profile && state.profile.goal ? ' Their goal: ' + ({ cut: 'lose fat (cutting)', bulk: 'gain muscle (bulking)', maintain: 'maintain weight' })[state.profile.goal] + '.' : '') + (state.profile && state.profile.name ? ' Their first name: ' + String(state.profile.name).split(' ')[0] + '.' : ''),
      'Favorite dishes (suggest these when they are served): ' + ((state.prefs.likes || []).join('; ') || 'none yet') + '. Disliked dishes (never suggest): ' + ((state.prefs.dislikes || []).join('; ') || 'none') + '.',
      'Today so far: eaten ' + t.eaten.cal + ' cal and ' + t.eaten.protein + 'g protein; burned ' + t.burned + ' cal in workouts; ' + t.left + ' cal left. A good next meal is about ' + target.cal + ' cal with at least ' + target.protein + 'g protein.',
      "Today's log:\n" + log,
      walletLine(state, now),
      '',
      'MENU being served. Each line is: number|name|station|serving|calories|protein g|carbs g|fat g',
      ctx.text,
      '',
      'Reply with ONE JSON object and nothing else: {"reply": "short, friendly text", "actions": [ ... ]}',
      'Actions you can use (zero or more):',
      '{"type":"log_food","n":<menu number>,"servings":1}  when the student says they ate something on the menu. Match loosely ("the chicken" = the chicken dish at the place they named).',
      '{"type":"log_custom","name":"...","cal":0,"protein":0,"carbs":0,"fat":0}  for food not on the menu. Use your best estimate and say it is an estimate.',
      '{"type":"log_exercise","name":"...","minutes":0,"calories":0}  when they mention a workout. Use the calories they give. If they give none, send calories 0 with the minutes and the app estimates.',
      '{"type":"suggest_plate","title":"...","items":[{"n":<menu number>,"servings":1}]}  to propose a specific meal from ONE location. The app shows it as a card with an "I ate this" button.',
      '{"type":"plan_day"}  when the student asks to plan their day, their meals for the day, or when to eat and work out around class. The app builds the plan from their calendar and today\'s menus and shows it.',
      '{"type":"recommend"}  to have the app pick the best hall and plate with its own math. Use this for a plain "where should I eat?".',
      '{"type":"set_goals","cal":0,"protein":0,"carbs":0,"fat":0}  only when the student states a goal.',
      '{"type":"set_mode","mode":"balanced|high-protein|lighter"}',
      '{"type":"taste","n":<menu number>,"like":true}  when the student says they love or hate a dish ("like":false = never suggest it again). For a dish not on today\'s menu use "name" instead of "n".',
      '{"type":"set_prefs","diet":"any|vegetarian|vegan","noPork":false,"noGluten":false,"avoid":["peanut"]}',
      '{"type":"undo"}  remove the last logged entry.',
      '{"type":"spend","what":"dollars|swipe|oldgold","amount":9.5,"place":"Zick\'s"}  when the student says they spent Food Dollars, used a meal swipe or an Old Gold. Logging food at the Pit or North already uses a swipe, so do not add one for that.',
      'PHOTOS: if the student sends a photo of food, name what you see and match it to items being served at places that are open now. Send ONE suggest_plate titled "From your photo" with your best matches and servings. Do NOT use log_food for a photo; the student taps "I ate this" to confirm. If something in the photo is not on the menu, say so and offer to log it as an estimate. If the photo is not food, say so kindly.',
      'Rules: Only use menu numbers that appear above. Never invent nutrition numbers for menu items. Prefer places that are OPEN NOW. After a workout, lean the next meal toward protein and say why in a few words. The app prints the numbers for anything you log, so keep "reply" to one to three sentences and do not repeat totals. Be upbeat and brief. You are not a doctor or dietitian. If the student describes skipping meals to compensate, eating very little, or anything that sounds unhealthy, do not help with that; say kindly that you would rather help them fuel well, and suggest talking to Deacon Health.',
    ].join('\n');
    return { text, index: ctx.index };
  }

  // Pull the JSON object out of whatever the model sent back.
  function parseModelReply(raw) {
    const s = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a !== -1 && b > a) {
      try {
        const o = JSON.parse(s.slice(a, b + 1));
        if (o && typeof o === 'object') return { reply: String(o.reply || ''), actions: Array.isArray(o.actions) ? o.actions : [] };
      } catch (e) { /* fall through */ }
    }
    return { reply: s, actions: [] };
  }

  // ---------- the built-in brain (works with no AI key) ----------
  function findMenuItem(phrase, menu, now, prefs) {
    const words = phrase.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !['the', 'and', 'had', 'ate', 'some', 'with', 'from', 'for', 'just', 'pit', 'north', 'lunch', 'dinner', 'breakfast'].includes(w));
    if (!words.length) return null;
    const ctx = buildMenuContext(menu, now, prefs);
    let best = null;
    for (const n of Object.keys(ctx.index)) {
      const ref = ctx.index[n];
      const name = menu.recipes[ref.id].name.toLowerCase();
      const nameWords = name.split(/\s+/);
      const hit = words.filter((w) => name.includes(w)).length;
      if (!hit) continue;
      const score = hit / words.length + hit / nameWords.length;
      if (!best || score > best.score) best = { n: Number(n), score, index: ctx.index };
    }
    return best && best.score >= 1 ? best : null;
  }

  function localBrain(text, state, menu, now) {
    const s = text.toLowerCase();
    const actions = [];
    let reply = '';
    let index = null;
    const burn = s.match(/burn(?:ed|t)?\s*(?:about|around|like)?\s*(\d{2,4})/) || s.match(/(\d{2,4})\s*(?:cal|kcal)\w*\s*burn/);
    const mins = s.match(/(\d{1,3})\s*(?:min|minutes)/) || (s.match(/(\d(?:\.\d)?)\s*(?:hr|hour)/) ? [null, String(Math.round(parseFloat(s.match(/(\d(?:\.\d)?)\s*(?:hr|hour)/)[1]) * 60))] : null);
    const activity = (s.match(/run|ran|jog|lift|weights|gym|basketball|soccer|walk|bike|cycl|swim|tennis|pickleball|golf|yoga|hike|row|elliptical|cardio|workout|worked out/) || [])[0];
    const money = s.match(/\$\s?(\d+(?:\.\d{1,2})?)/) || s.match(/(\d+(?:\.\d{1,2})?)\s*(?:food )?dollars/);
    if (/^\s*undo|remove (the )?last|take that back/.test(s)) {
      actions.push({ type: 'undo' });
    } else if (money && /spent|paid|spend|cost|charged/.test(s)) {
      const place = menu.locations.find((l) => s.includes(l.name.toLowerCase().replace(/^the /, '')));
      actions.push({ type: 'spend', what: 'dollars', amount: parseFloat(money[1]), place: place ? place.name : '' });
      reply = state.wallet ? 'Got it.' : 'Set up your meal plan in the Wallet first and I will keep track.';
    } else if (/old gold/.test(s) && /used|swiped|got|spent/.test(s)) {
      actions.push({ type: 'spend', what: 'oldgold' });
      reply = 'Got it.';
    } else if (/\b(used|spent) (a |one )?(meal )?swipe|\bswiped\b/.test(s)) {
      actions.push({ type: 'spend', what: 'swipe' });
      reply = 'Got it.';
    } else if (/swipes?|food dollars|old golds?|balance|meal plan/.test(s) && /how many|left|balance|how much|\?/.test(s)) {
      reply = state.wallet ? walletLine(state, now) : 'Set up your meal plan in the Wallet and I will track your swipes and Food Dollars.';
    } else if (burn || (activity && mins)) {
      const name = activity ? activity.replace('ran', 'run').replace('worked out', 'workout') : 'workout';
      actions.push({ type: 'log_exercise', name: name.charAt(0).toUpperCase() + name.slice(1), minutes: mins ? parseInt(mins[1], 10) : 0, calories: burn ? parseInt(burn[1], 10) : 0 });
      actions.push({ type: 'recommend' });
      reply = 'Nice work. I added that to your day. Here is a plate to refuel, leaning toward protein.';
    } else if (activity && !mins) {
      reply = 'How long did you go, or how many calories did your watch say? Try "ran 30 minutes" or "lifted, burned 250".';
    } else if (/high[- ]protein|more protein|bulk/.test(s)) {
      actions.push({ type: 'set_mode', mode: 'high-protein' }, { type: 'recommend' });
      reply = 'Switching to high protein plates.';
    } else if (/light|smaller|not that hungry/.test(s)) {
      actions.push({ type: 'set_mode', mode: 'lighter' }, { type: 'recommend' });
      reply = 'Going lighter.';
    } else if (/\b(ate|had|eating|got|finished)\b/.test(s)) {
      const phrases = s.replace(/.*?\b(ate|had|eating|got|finished)\b/, '').split(/,| and | with |\+/);
      let found = 0;
      for (const p of phrases) {
        const m = findMenuItem(p, menu, now, null);
        if (m) { index = m.index; actions.push({ type: 'log_food', n: m.n, servings: /\b(two|2|double)\b/.test(p) ? 2 : 1 }); found += 1; }
      }
      reply = found ? 'Got it, logged.' : 'I could not match that to today\'s menu. Use the Browse section to tap what you ate, or add a free AI key in Settings and I can understand anything you type.';
    } else if (/where|which|what should|hungry|eat|plate|recommend|suggest|dinner|lunch|breakfast|food|open/.test(s)) {
      const only = menu.locations.find((l) => s.includes(l.name.toLowerCase().replace(/^the /, '')) || s.includes(l.id));
      actions.push({ type: 'recommend', loc: only ? only.id : undefined });
      reply = only ? 'Here is what I would get at ' + only.name + '.' : 'Here is where I would go right now.';
    } else {
      reply = 'Without an AI key I understand a few things: "where should I eat?", "I had the grilled chicken", "ran 30 minutes", "burned 400", "high protein", "undo". Add a free key in Settings and you can type anything.';
    }
    return { reply, actions, index };
  }

  function walletLine(state, now) {
    const st = walletStatus(state, now);
    if (!st) return 'Meal plan: not set up (the student can set it up in the Wallet).';
    return 'Meal plan' + (st.plan ? ' (' + st.plan.name + ')' : '') + ': ' + (st.meals ? st.meals.left + ' swipes left' + (state.wallet.weekly ? ' this week' : '') : '') + (st.oldGolds ? ', ' + st.oldGolds.left + ' Old Golds' : '') + ', $' + state.wallet.dollars.toFixed(2) + ' Food Dollars. ' + st.warn.join(' ');
  }

  const Engine = { PLANS, TERMS, planById, termFor, setupWallet, refreshWallet, spend, unspend, swipeForHall, walletStatus, walletLine, placeTiming, calcGoals, planDay, setTaste, menuTrends, fmtClock, placeStatus, weekSummary, parseHours, parseDays, mealStatus, activeMeal, mealLabel, okForPrefs, role, mealItems, buildPlate, DEFAULT_GOALS, dayKey, newState, dayLog, dayTotals, mealsLeft, mealTarget, rankLocations, estimateBurn, logFood, applyActions, buildMenuContext, buildSystemPrompt, parseModelReply, localBrain, findMenuItem };
  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
  else root.Engine = Engine;
})(typeof window !== 'undefined' ? window : globalThis);

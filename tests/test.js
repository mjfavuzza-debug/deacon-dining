// Run with:  node tests/test.js
const assert = require('assert');
const E = require('../docs/engine.js');
const { parseMenu } = require('../scraper/parse.js');
const menu = JSON.parse(require('fs').readFileSync(__dirname + '/fixture-menu.json', 'utf8'));
let passed = 0;
function test(name, fn) { fn(); passed += 1; console.log('ok  ' + name); }
const at = (h, m, day) => { const d = new Date(2026, 10, 16 + (day || 0), h, m || 0); return d; }; // Nov 16, 2026 is a Monday

test('parser reads meals, stations and nutrition, including the active tab', () => {
  const html = '<div class="c-tabs-nav"><a><div class="c-tabs-nav__link-inner">LUNCH (11am-2pm)</div></a><a><div class="c-tabs-nav__link-inner">DINNER (4:30pm-9pm)</div></a></div>' +
    '<div class="c-tab"><div class="c-tab__content"><h4 class="toggle-menu-station-data" data-id="1">southern kitchen</h4><div id="recipe-nutrition-a" style="display: none">{"name":"Eggs","serving_size":"0.5 cup","attributes":[{"icon":"vegetarian"}],"allergens_list":"Eggs","facts":[{"label":"Calories","value":220},{"label":"Protein","value":15},{"label":"Total Fat","value":17},{"label":"Total Carbohydrate","value":1}]}</div></div></div>' +
    '<div class="c-tab is-active"><div class="c-tab__content"><h4 class="toggle-menu-station-data" data-id="2">grill</h4><div id="recipe-nutrition-b">{"name":"Pizza","facts":[{"label":"Calories","value":240},{"label":"Total Fat","value":82}]}</div><div id="recipe-nutrition-c">not json</div></div></div>';
  const p = parseMenu(html);
  assert.deepStrictEqual(p.meals.map((m) => m.name + '|' + m.hours), ['Lunch|11am-2pm', 'Dinner|4:30pm-9pm']);
  assert.strictEqual(p.recipes.a.protein, 15);
  assert.strictEqual(p.recipes.b.flag, true);
  assert.strictEqual(p.errors, 1);
});

test('hours and day ranges', () => {
  assert.deepStrictEqual(E.parseHours('4:30pm-9pm'), { start: 990, end: 1260 });
  assert.deepStrictEqual(E.parseHours('11am-12am'), { start: 660, end: 1440 });
  assert.deepStrictEqual(E.parseDays('Sun - Wed'), [0, 1, 2, 3]);
  assert.deepStrictEqual(E.parseDays('Mon - Sun'), [1, 2, 3, 4, 5, 6, 0]);
  assert.strictEqual(E.parseDays('Dinner'), null);
});

test('knows what is open at 6 pm Monday and what is not on Saturday', () => {
  const pit = menu.locations.find((l) => l.id === 'pit');
  assert.strictEqual(E.activeMeal(pit, at(18)).status, 'open');
  assert.strictEqual(E.activeMeal(pit, at(6)).status, 'later');
  assert.strictEqual(E.activeMeal(pit, at(12)).meal.name, 'Lunch');
  assert.strictEqual(E.activeMeal(pit, at(22)), null);
  const shortys = menu.locations.find((l) => l.id === 'shortys');
  assert.strictEqual(E.activeMeal(shortys, at(18)).status, 'open');
  assert.strictEqual(E.activeMeal(shortys, at(18, 0, 5)), null); // Saturday
});

test('builds a plate near the target and ranks every open place', () => {
  const s = E.newState();
  const ranked = E.rankLocations(menu, s, at(18));
  assert.ok(ranked.length >= 5, 'expected 5+ places, got ' + ranked.length);
  for (const r of ranked) {
    assert.ok(r.plate.items.length >= 1);
    console.log('     ' + r.loc.name.padEnd(18) + r.plate.totals.cal + ' cal, ' + r.plate.totals.protein + 'g protein: ' + r.plate.items.map((i) => (i.servings > 1 ? i.servings + 'x ' : '') + i.name).join(' + '));
  }
  const top = ranked[0];
  assert.ok(Math.abs(top.plate.totals.cal - top.target.cal) < top.target.cal * 0.25, 'top plate should be within 25% of target');
  assert.ok(!top.plate.items.some((i) => /Pizza$/.test(i.name) && menu.recipes[i.id].flag), 'flagged items are never auto-picked');
});

test('shuffle gives a different main', () => {
  const s = E.newState();
  const pit = menu.locations.find((l) => l.id === 'pit');
  const dinner = pit.meals.find((m) => m.name === 'Dinner');
  const t = E.mealTarget(s, at(18));
  const a = E.buildPlate(menu, dinner, t, s.prefs, { seed: 1, kind: 'hall' });
  const b = E.buildPlate(menu, dinner, t, s.prefs, { seed: 2, kind: 'hall', avoidIds: a.items.map((i) => i.id) });
  assert.notStrictEqual(a.items[0].id, b.items[0].id);
});

test('vegan and no-pork filters hold', () => {
  const s = E.newState();
  s.prefs.diet = 'vegan';
  for (const r of E.rankLocations(menu, s, at(18))) for (const i of r.plate.items) assert.ok(menu.recipes[i.id].tags.includes('vegan'), i.name + ' is not vegan');
  s.prefs = { diet: 'any', noPork: true, noGluten: false, avoid: ['milk'] };
  for (const r of E.rankLocations(menu, s, at(18))) for (const i of r.plate.items) { assert.ok(!/milk/i.test(menu.recipes[i.id].allergens), i.name); assert.ok(!menu.recipes[i.id].tags.includes('pork')); }
});

test('AI actions log food, workouts and goals, and the day adds up', () => {
  const s = E.newState();
  const now = at(18);
  const { text, index } = E.buildSystemPrompt(s, menu, now);
  assert.ok(text.includes('OPEN NOW'));
  const n = Object.keys(index).find((k) => menu.recipes[index[k].id].name === 'Sauteed Chicken Teriyaki');
  const raw = '```json\n{"reply":"Logged it!","actions":[{"type":"log_food","n":' + n + ',"servings":2},{"type":"log_exercise","name":"Run","minutes":30,"calories":350},{"type":"log_exercise","name":"Lifting","minutes":45,"calories":0},{"type":"set_goals","cal":2600,"protein":150},{"type":"suggest_plate","title":"Refuel","items":[{"n":' + n + ',"servings":1}]},{"type":"log_food","n":99999}]}\n```';
  const parsed = E.parseModelReply(raw);
  assert.strictEqual(parsed.reply, 'Logged it!');
  const res = E.applyActions(s, parsed.actions, menu, now, index);
  const t = E.dayTotals(s, now);
  assert.strictEqual(t.eaten.cal, 460);
  assert.strictEqual(t.eaten.protein, 44);
  assert.ok(t.burned > 350, 'second workout should be estimated');
  assert.strictEqual(t.budget, 2600 + t.burned);
  assert.strictEqual(res.plates.length, 1);
  assert.ok(res.notes.some((x) => /could not match/.test(x)));
  E.applyActions(s, [{ type: 'undo' }], menu, now, index);
  assert.strictEqual(E.dayLog(s, now).length, 2);
  console.log('     prompt size: about ' + Math.round(text.length / 4) + ' tokens');
});

test('plain text from a model still becomes a reply', () => {
  assert.deepStrictEqual(E.parseModelReply('Sure thing'), { reply: 'Sure thing', actions: [] });
});

test('built-in brain (no AI key) handles the basics', () => {
  const s = E.newState();
  const now = at(18);
  let b = E.localBrain('where should I eat?', s, menu, now);
  assert.strictEqual(b.actions[0].type, 'recommend');
  b = E.localBrain('I ran 30 minutes', s, menu, now);
  assert.deepStrictEqual([b.actions[0].type, b.actions[0].minutes], ['log_exercise', 30]);
  b = E.localBrain('lifted and burned 400', s, menu, now);
  assert.strictEqual(b.actions[0].calories, 400);
  b = E.localBrain('I had the chicken teriyaki and jasmine rice', s, menu, now);
  assert.strictEqual(b.actions.length, 2);
  const res = E.applyActions(s, b.actions, menu, now, b.index);
  assert.ok(/Chicken Teriyaki/.test(res.notes[0]) && /Jasmine Rice/.test(res.notes[1]), res.notes.join(' / '));
  b = E.localBrain('what should I get at zicks', s, menu, now);
  assert.strictEqual(b.actions[0].loc, 'zicks');
});

test('near the calorie goal the plate gets lighter, never tiny', () => {
  const s = E.newState();
  const now = at(18);
  E.logFood(s, now, { name: 'Big lunch', cal: 1900, protein: 80, carbs: 100, fat: 60 }, 1, '');
  const t = E.mealTarget(s, now);
  assert.strictEqual(t.cal, 350);
  assert.ok(t.note.length > 0);
});

test('place status lines and the week summary', () => {
  const pit = menu.locations.find((l) => l.id === 'pit');
  assert.deepStrictEqual(E.placeStatus(pit, at(18)), { state: 'open', text: 'Dinner until 9pm' });
  assert.deepStrictEqual(E.placeStatus(pit, at(6)), { state: 'later', text: 'Breakfast at 7am' });
  assert.strictEqual(E.placeStatus(pit, at(22)).state, 'closed');
  const s = E.newState();
  E.logFood(s, at(18), { name: 'x', cal: 500, protein: 60, carbs: 1, fat: 1 }, 1, '');
  const w = E.weekSummary(s, at(18));
  assert.strictEqual(w.length, 7);
  assert.deepStrictEqual([w[6].logged, w[6].proteinHit, w[5].logged], [true, true, false]);
});

test('trends from saved days', () => {
  const h = { dishes: [['Grilled Chicken', 180, 32, 0, 4, '', 0], ['Pasta Primavera', 510, 20, 99, 5, 'vegetarian', 0], ['Pork Chop', 300, 30, 0, 12, 'pork', 0]], days: {} };
  const day = (pit, north) => ({ pit: { Dinner: [['Allgood', pit]] }, north: { Dinner: [['Southern Kitchen', north]] } });
  h.days['2026-11-16'] = day([0, 1], [0, 2]); // Monday
  h.days['2026-11-17'] = day([0], [0, 2]);
  h.days['2026-11-23'] = day([0, 1], [2]); // Monday
  const t = E.menuTrends(h, '2026-11-23');
  assert.deepStrictEqual(t.wins, { pit: 0, north: 2, tie: 1 });
  assert.ok(t.weekly.some((w) => w.name === 'Pasta Primavera' && w.weekday === 'Monday'));
  assert.strictEqual(t.lean[0].name, 'Grilled Chicken');
});

test('a place with no menu posted shows as closed', () => {
  const loc = { id: 'pit', name: 'The Pit', kind: 'hall', meals: [], noMenu: true };
  assert.deepStrictEqual(E.placeStatus(loc, at(12)), { state: 'closed', text: 'No menu posted today' });
  const m = { locations: [loc], recipes: {} };
  assert.strictEqual(E.rankLocations(m, E.newState(), at(12)).length, 0);
});

test('likes come back more, dislikes never', () => {
  const s = E.newState();
  const pit = menu.locations.find((l) => l.id === 'pit');
  const dinner = pit.meals.find((m) => m.name === 'Dinner');
  const t = E.mealTarget(s, at(18));
  const first = E.buildPlate(menu, dinner, t, s.prefs, { seed: 3, kind: 'hall' });
  const banned = first.items[0].name;
  E.setTaste(s.prefs, banned, false);
  for (let seed = 1; seed <= 15; seed++) assert.ok(!E.buildPlate(menu, dinner, t, s.prefs, { seed, kind: 'hall' }).items.some((i) => i.name === banned));
  const pickMain = (p) => E.buildPlate(menu, dinner, t, p, { seed: 0, kind: 'hall' });
  const fav = E.mealItems(menu, dinner, s.prefs, 'hall').find((i) => i.role === 'main' && i.r.name !== banned).r.name;
  let withLike = 0, without = 0;
  const p2 = Object.assign({}, s.prefs); E.setTaste(p2, fav, true);
  for (let seed = 1; seed <= 20; seed++) {
    if (E.buildPlate(menu, dinner, t, p2, { seed, kind: 'hall' }).items.some((i) => i.name === fav)) withLike++;
    if (E.buildPlate(menu, dinner, t, s.prefs, { seed, kind: 'hall' }).items.some((i) => i.name === fav)) without++;
  }
  assert.ok(withLike > without, 'liked dish shows up more: ' + withLike + ' vs ' + without);
  E.setTaste(s.prefs, banned, null);
  assert.ok(!s.prefs.dislikes.includes(banned));
});

test('goals from body stats, with safe floors', () => {
  const g = E.calcGoals({ heightFt: 5, heightIn: 10, weightLb: 170, age: 19, sex: 'male', activity: 'active', goal: 'maintain' });
  // 77.1 kg, 177.8 cm: 10*77.1 + 6.25*177.8 - 95 + 5 = 1792; x1.55 = 2778
  assert.strictEqual(g.cal, 2800);
  assert.strictEqual(g.protein, 120);
  const cut = E.calcGoals({ heightFt: 5, heightIn: 10, weightLb: 170, age: 19, sex: 'male', activity: 'active', goal: 'cut' });
  assert.strictEqual(cut.cal, 2350); // 2778 minus 15% (417, under the 500 cap) = 2361
  const tiny = E.calcGoals({ heightFt: 4, heightIn: 11, weightLb: 95, age: 20, sex: 'female', activity: 'sedentary', goal: 'cut' });
  assert.strictEqual(tiny.cal, 1200, 'never below the floor');
  assert.ok(tiny.floored);
  assert.strictEqual(E.calcGoals({ weightLb: 0 }), null);
});

test('avoided places are skipped, favorites get a boost', () => {
  const s = E.newState();
  const all = E.rankLocations(menu, s, at(18), { seed: 4 }).map((r) => r.loc.id);
  s.prefs.avoidPlaces = [all[0]];
  assert.ok(!E.rankLocations(menu, s, at(18), { seed: 4 }).some((r) => r.loc.id === all[0]));
  s.prefs.avoidPlaces = [];
  const last = all[all.length - 1];
  const before = E.rankLocations(menu, s, at(18), { seed: 4 }).find((r) => r.loc.id === last).score;
  s.prefs.favPlaces = [last];
  assert.ok(E.rankLocations(menu, s, at(18), { seed: 4 }).find((r) => r.loc.id === last).score > before);
});

test('meal plan: plan list or typed numbers, one swipe per hall visit, pace warnings', () => {
  const s = E.newState();
  const d = (k, h) => new Date(k + 'T' + String(h || 12).padStart(2, '0') + ':00:00');
  // Picking a plan at the start of the term uses the full amounts.
  E.setupWallet(s, d('2026-08-18'), { planId: 'base', fresh: true });
  assert.deepStrictEqual([s.wallet.meals, s.wallet.oldGolds, s.wallet.dollars], [115, 70, 250]);
  // Halfway through, someone types what is left instead.
  E.setupWallet(s, d('2026-12-01'), { planId: 'blackplus', fresh: false, meals: '40', dollars: '120.50' });
  assert.deepStrictEqual([s.wallet.meals, s.wallet.oldGolds, s.wallet.dollars], [40, null, 120.5]);
  // Logging three dishes at the Pit is one swipe; a retail place is not.
  E.swipeForHall(s, d('2026-12-01', 12), 'The Pit');
  assert.strictEqual(E.swipeForHall(s, d('2026-12-01', 12), 'The Pit'), '');
  assert.strictEqual(E.swipeForHall(s, d('2026-12-01', 12), "Zick's"), '');
  assert.strictEqual(s.wallet.meals, 39);
  assert.match(E.spend(s, d('2026-12-01'), 'dollars', 9.5, "Zick's"), /\$111\.00 left/);
  const id = s.wallet.log[s.wallet.log.length - 1].id;
  E.unspend(s, id);
  assert.strictEqual(s.wallet.dollars, 120.5, 'undo puts the money back');
  // Using 5 swipes a day with 35 left and two weeks to go runs out early.
  for (let i = 0; i < 20; i++) E.spend(s, d('2026-12-05'), 'swipe');
  const st = E.walletStatus(s, d('2026-12-05'));
  assert.ok(st.warn.some((x) => /run out around/.test(x)), st.warn.join(' '));
  assert.match(st.dollars.text, /plus \$300 more when spring starts/);
  // Weekly plans start over on Thursday.
  E.setupWallet(s, d('2026-12-01'), { planId: 'freedom', fresh: false, meals: 3, dollars: 10 });
  E.refreshWallet(s, d('2026-12-03', 8));
  assert.strictEqual(s.wallet.meals, 21);
  // The built-in brain understands spending.
  const out = E.localBrain('spent $8.25 at zick\'s', s, { locations: [{ id: 'zicks', name: "Zick's" }] }, d('2026-12-03'));
  assert.deepStrictEqual(out.actions[0], { type: 'spend', what: 'dollars', amount: 8.25, place: "Zick's" });
  E.applyActions(s, out.actions, { recipes: {} }, d('2026-12-03'), null);
  assert.strictEqual(s.wallet.dollars, 1.75);
});

console.log('\n' + passed + ' tests passed');

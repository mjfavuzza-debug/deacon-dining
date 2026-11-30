// Keeps docs/history.json: every day's dining hall and retail menus, stored compactly,
// so the app can find patterns across days. Run after collect.js:  node scraper/history.js
// Backfill from the GitHub history once:  node scraper/history.js --backfill
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const FILE = path.join(__dirname, '..', 'docs', 'history.json');
const HISTORY_JS = path.join(__dirname, '..', 'docs', 'history-data.js');

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return { dishes: [], days: {} }; }
}

// dishes: [[name, cal, protein, carbs, fat, tags]]; a dish is the same if name and numbers match.
function dishIndex(h, r) {
  const key = [r.name, r.cal, r.protein, r.carbs, r.fat].join('|');
  if (!h._keys) { h._keys = new Map(); h.dishes.forEach((d, i) => h._keys.set(d.slice(0, 5).join('|'), i)); }
  if (h._keys.has(key)) return h._keys.get(key);
  h.dishes.push([r.name, r.cal, r.protein || 0, r.carbs || 0, r.fat || 0, (r.tags || []).join(','), r.flag ? 1 : 0]);
  h._keys.set(key, h.dishes.length - 1);
  return h.dishes.length - 1;
}

// One day: { locId: { mealName: [[station, [dishIdx...]], ...] } }. Chains are skipped: their menus never change.
function addDay(h, menu) {
  const day = {};
  for (const loc of menu.locations) {
    if (loc.kind === 'chain') continue;
    const meals = {};
    for (const meal of loc.meals) {
      meals[meal.name] = meal.stations.map((st) => [st.name, st.items.filter((id) => menu.recipes[id]).map((id) => dishIndex(h, menu.recipes[id]))]);
    }
    if (Object.keys(meals).length) day[loc.id] = meals;
  }
  if (Object.keys(day).length) h.days[menu.date] = day;
}

function save(h) {
  delete h._keys;
  const keys = Object.keys(h.days).sort();
  while (keys.length > 120) delete h.days[keys.shift()]; // about one semester
  const sorted = {};
  for (const k of Object.keys(h.days).sort()) sorted[k] = h.days[k];
  h.days = sorted;
  fs.writeFileSync(FILE, JSON.stringify(h));
  fs.writeFileSync(HISTORY_JS, 'window.HISTORY = ' + JSON.stringify(h) + ';\n');
  console.log('History: ' + Object.keys(h.days).length + ' days, ' + h.dishes.length + ' distinct dishes.');
}

if (require.main === module) {
  const h = load();
  if (process.argv.includes('--backfill')) {
    // The last saved menu for each date in the git history.
    const lines = execSync('git log --format=%H -- docs/menu.json', { cwd: path.join(__dirname, '..') }).toString().trim().split('\n').reverse();
    const byDate = {};
    for (const sha of lines) {
      try {
        const m = JSON.parse(execSync('git show ' + sha + ':docs/menu.json', { cwd: path.join(__dirname, '..'), maxBuffer: 64 * 1024 * 1024 }).toString());
        if (!m.snapshot) byDate[m.date] = m; // skip the first-night starter snapshot (dinner only)
      } catch (e) { /* skip unreadable */ }
    }
    for (const d of Object.keys(byDate).sort()) addDay(h, byDate[d]);
  } else {
    addDay(h, JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'menu.json'), 'utf8')));
  }
  save(h);
}

module.exports = { addDay, load, save };

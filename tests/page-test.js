// Full page test in a pretend browser. Needs jsdom once:  npm install jsdom
// Run with:  node tests/page-test.js docs
const { JSDOM } = require('jsdom');
const fs = require('fs');
const dir = process.argv[2] || 'docs';
const RELAY = 'https://deacon-plate.example.workers.dev/';
const assert = require('assert');
(async () => {
  const html = fs.readFileSync(dir + '/index.html', 'utf8')
    .replace('<script src="config.js"></script>', '<script>window.DEACON_CONFIG = { relayUrl: "" };</script>')
    .replace('<script src="history-data.js"></script>', '<script>' + fs.readFileSync(dir + '/history-data.js', 'utf8') + '</script>')
    .replace('<script src="menu-data.js"></script>', '<script>' + fs.readFileSync(dir + '/menu-data.js', 'utf8') + '</script>')
    .replace('<script src="engine.js"></script>', '<script>' + fs.readFileSync(dir + '/engine.js', 'utf8') + '</script>')
    .replace('<script src="calendar.js"></script>', '<script>' + fs.readFileSync(dir + '/calendar.js', 'utf8') + '</script>')
    .replace('<script src="app.js"></script>', '<script>' + fs.readFileSync(dir + '/app.js', 'utf8') + '</script>');
  const errors = [];
  const { VirtualConsole } = require('jsdom');
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(String(e.stack || e)));
  vc.on('error', (e) => errors.push(String(e)));
  let fetchCalls = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', url: 'https://example.test/', virtualConsole: vc, pretendToBeVisual: true,
    beforeParse(w) {
      w.localStorage.setItem('deaconplate.v1', JSON.stringify({ onboarded: true })); // set-up already done
      // Pin the clock to Monday Nov 16, 2026, 6:30 pm
      const RealDate = w.Date; const fixed = new RealDate(2026, 10, 16, 18, 30).getTime();
      w.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } };
      w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
      w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
      w.fetch = async (url, opts) => { fetchCalls.push({ url, opts }); return w.__fetchImpl(url, opts); };
    },
  });
  const w = dom.window; const d = w.document;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(50);
  assert.deepStrictEqual(errors, [], 'page errors: ' + errors.join('\n'));
  const txt = (sel) => d.querySelector(sel).textContent.replace(/\s+/g, ' ').trim();
  assert.ok(/had more high-protein dinner options/.test(txt('#trends')), 'trends render');
  console.log('TRENDS :', txt('#trends').slice(0, 200));
  console.log('PICK   :', txt('#pick').slice(0, 260));
  console.log('TODAY  :', txt('#today').slice(0, 160));
  assert.ok(/Top pick/.test(txt('#pick')));
  // thumbs down on the first dish of the ticket swaps it out
  const firstDish = d.querySelector('#pick .plate li .what').firstChild.textContent.replace(/^\d+ x /, '');
  d.querySelector('#pick .t-down').click();
  assert.ok(![...d.querySelectorAll('#pick .plate li .what')].some((el) => el.firstChild.textContent.replace(/^\d+ x /, '') === firstDish), 'disliked dish left the ticket');
  d.querySelector('#open-settings').click();
  assert.ok(d.querySelector('#tastes').textContent.includes(firstDish));
  d.querySelector('#cancel-settings').click();
  // eat the top pick
  d.querySelector('#pick [data-eat]').click();
  console.log('AFTER EAT:', txt('#today').slice(0, 120));
  assert.ok(d.querySelector('#pick .plate.eaten'), 'ticket shows the Logged stamp');
  // tap a place in the strip
  d.querySelector('[data-place="cfa"]').click();
  assert.ok(/Chick-fil-A/.test(txt('#pick h3')), txt('#pick'));
  d.querySelector('[data-place="cfa"]').click();
  assert.ok(d.querySelectorAll('#logged .log li').length >= 1);
  // no-key chat
  d.querySelector('#chat-input').value = 'lifted and burned 400';
  d.querySelector('#chat-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await wait(30);
  assert.ok(/Burned 400/.test(txt('#today')), txt('#today'));
  assert.strictEqual(fetchCalls.length, 0, 'no network without a key');
  assert.ok(/It is on the ticket/.test(txt('#messages')));
  // shuffle the ticket
  const before = d.querySelector('#pick .plate ul').textContent;
  d.querySelector('#pick [data-shuffle]').click();
  assert.notStrictEqual(d.querySelector('#pick .plate ul').textContent, before, 'shuffle changes the plate');
  // browse + search + add
  d.querySelector('#b-loc').value = 'cfa'; d.querySelector('#b-loc').dispatchEvent(new w.Event('change'));
  d.querySelector('#b-search').value = 'nuggets'; d.querySelector('#b-search').dispatchEvent(new w.Event('input'));
  assert.strictEqual(d.querySelectorAll('#browse .item').length, 4);
  d.querySelector('#browse [data-add]').click();
  // settings: add a Gemini key and goals
  d.querySelector('#open-settings').click();
  d.querySelector('#g-cal').value = '2600'; d.querySelector('#g-protein').value = '150'; d.querySelector('#ai-provider').value = 'gemini'; d.querySelector('#ai-key').value = 'TEST-KEY';
  d.querySelector('#settings-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  assert.ok(/own Gemini key/.test(txt('#ai-hint')), txt('#ai-hint'));
  // simulated Gemini reply
  w.__fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    const sys = body.systemInstruction.parts[0].text;
    const line = sys.split('\n').find((l) => /\|Sauteed Chicken Teriyaki\|/.test(l));
    const n = line.split('|')[0];
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ reply: 'Teriyaki logged. Try this to finish strong.', actions: [{ type: 'log_food', n: Number(n), servings: 1 }, { type: 'suggest_plate', title: 'Protein finisher', items: [{ n: Number(n), servings: 2 }] }] }) }] } }] }) };
  };
  d.querySelector('#chat-input').value = 'had the chicken teriyaki at north';
  d.querySelector('#chat-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await wait(50);
  const call = fetchCalls[0];
  assert.strictEqual(fetchCalls.length, 1);
  assert.ok(/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-flash-latest:generateContent$/.test(call.url), call.url);
  assert.strictEqual(call.opts.headers['x-goog-api-key'], 'TEST-KEY');
  assert.ok(!/TEST-KEY/.test(call.url), 'key never goes in the URL');
  const sent = JSON.parse(call.opts.body);
  assert.strictEqual(sent.contents[0].role, 'user');
  for (let i = 1; i < sent.contents.length; i++) assert.notStrictEqual(sent.contents[i].role, sent.contents[i - 1].role, 'turns alternate');
  const msgs = txt('#messages');
  assert.ok(/Teriyaki logged/.test(msgs) && /Logged Sauteed Chicken Teriyaki: 230 cal, 22g protein/.test(msgs) && /Protein finisher/.test(msgs), msgs.slice(-400));
  // Gemini overloaded (503) on the first model: retries, then moves to the next model
  fetchCalls = [];
  w.__fetchImpl = async (url) => (/gemini-flash-latest/.test(url)
    ? { ok: false, status: 503, json: async () => ({ error: { message: 'The model is overloaded.' } }) }
    : { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"reply":"Back online.","actions":[]}' }] } }] }) });
  d.querySelector('#chat-input').value = 'hello there';
  d.querySelector('#chat-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await wait(2800);
  assert.strictEqual(fetchCalls.length, 3, 'two tries on the busy model, then the next one');
  assert.ok(/gemini-3\.5-flash-lite/.test(fetchCalls[2].url));
  assert.ok(/Back online/.test(txt('#messages')));
  fetchCalls = [];
  // Claude provider + an error falls back to the built-in brain
  d.querySelector('#open-settings').click();
  d.querySelector('#ai-provider').value = 'claude';
  d.querySelector('#settings-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  w.__fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({ error: { message: 'rate' } }) });
  d.querySelector('#chat-input').value = 'where should I eat?';
  d.querySelector('#chat-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await wait(50);
  const c2 = fetchCalls[fetchCalls.length - 1];
  assert.strictEqual(c2.url, 'https://api.anthropic.com/v1/messages');
  assert.strictEqual(JSON.parse(c2.opts.body).model, 'claude-haiku-5-5');
  assert.ok(/usage limit/.test(txt('#messages')) && /built-in brain/.test(txt('#messages')));
  // saved state survives
  const saved = JSON.parse(w.localStorage.getItem('deaconplate.v1'));
  assert.strictEqual(saved.goals.cal, 2600);
  assert.ok(saved.days['2026-11-16'].log.length >= 4);
  console.log('FINAL TODAY:', txt('#today').slice(0, 200));
  assert.deepStrictEqual(errors, [], 'page errors: ' + errors.join('\n'));
  // ---- second load: the shared relay is configured, the person has no key ----
  const html2 = html.replace('window.DEACON_CONFIG = { relayUrl: "" }', 'window.DEACON_CONFIG = { relayUrl: "' + RELAY + '" }');
  const calls2 = [];
  const dom2 = new JSDOM(html2, {
    runScripts: 'dangerously', url: 'https://mjfavuzza-debug.github.io/deacon-dining/', virtualConsole: vc, pretendToBeVisual: true,
    beforeParse(w2) {
      w2.localStorage.setItem('deaconplate.v1', JSON.stringify({ onboarded: true }));
      const RealDate = w2.Date; const fixed = new RealDate(2026, 10, 16, 18, 30).getTime();
      w2.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } };
      w2.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
      w2.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
      let n = 0;
      w2.fetch = async (url, opts) => {
        calls2.push({ url, opts });
        if (/\/calendar$/.test(url)) return { ok: true, status: 200, json: async () => ({ ics: 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nSUMMARY:FYS: Fintech and Big Data\nDTSTART:20261116T190000\nDTEND:20261116T195000\nEND:VEVENT\nEND:VCALENDAR' }) };
        n += 1;
        if (n === 1) return { ok: false, status: 503, json: async () => ({ error: 'busy' }) };
        const sys = JSON.parse(opts.body).system;
        const line = sys.split('\n').find((l) => /\|Ancho-Lime Chicken\|/.test(l));
        return { ok: true, status: 200, json: async () => ({ text: JSON.stringify({ reply: 'Nice, logged it.', actions: [{ type: 'log_food', n: Number(line.split('|')[0]), servings: 2 }] }) }) };
      };
    },
  });
  await wait(50);
  const d2 = dom2.window.document;
  const t2 = (sel) => d2.querySelector(sel).textContent.replace(/\s+/g, ' ').trim();
  assert.ok(/AI chat is on\. Type anything/.test(t2('#ai-hint')), t2('#ai-hint'));
  d2.querySelector('#open-settings').click();
  assert.strictEqual(d2.querySelector('#own-key').hidden, true, 'no key box when using the shared AI');
  d2.querySelector('#cancel-settings').click();
  d2.querySelector('#chat-input').value = 'had two scoops of the ancho lime chicken at la sabrosa';
  d2.querySelector('#chat-form').dispatchEvent(new dom2.window.Event('submit', { cancelable: true }));
  await wait(2200);
  assert.strictEqual(calls2.length, 2, 'busy relay gets one retry');
  assert.strictEqual(calls2[1].url, RELAY);
  const sent2 = JSON.parse(calls2[1].opts.body);
  assert.ok(sent2.system.startsWith('You are Deacon Plate'));
  assert.strictEqual(sent2.turns[0].who, 'me');
  assert.ok(!/key/i.test(JSON.stringify(calls2[1].opts.headers)), 'no key is sent from the page');
  assert.ok(/Logged 2 x|Logged Ancho-Lime Chicken x2: 300 cal, 52g protein/.test(t2('#messages')), t2('#messages').slice(-300));
  console.log('RELAY  :', t2('#messages').slice(-160));
  // plan my day with a calendar (fresh day: nothing eaten yet)
  d2.querySelector('#open-settings').click();
  d2.querySelector('#clear-day').click();
  d2.querySelector('#open-settings').click();
  d2.querySelector('#cal-url').value = 'https://calendar.google.com/calendar/ical/x/private-1/basic.ics';
  d2.querySelector('#settings-form').dispatchEvent(new dom2.window.Event('submit', { cancelable: true }));
  d2.querySelector('[data-plan="open"]').click();
  await wait(100);
  const planTxt = t2('#plan');
  console.log('PLAN   :', planTxt.slice(0, 260));
  assert.ok(/Planned around 1 event/.test(planTxt), planTxt);
  assert.ok(d2.querySelector('#plan .tl.busy') && /FYS: Fintech/.test(t2('#plan .tl.busy')));
  assert.ok(d2.querySelectorAll('#plan .tl.meal').length >= 1, 'a meal is planned');
  const calCall = calls2.find((c) => /\/calendar$/.test(c.url));
  assert.strictEqual(calCall.url, RELAY.replace(/\/$/, '') + '/calendar');
  // eating the planned dinner re-plans
  d2.querySelector('#plan [data-eat]').click();
  await wait(30);
  assert.ok(!/Dinner at/.test(t2('#plan')) || d2.querySelector('#plan .plate.eaten') === null, 'plan updates after eating');
  // ---- third load: a brand-new visitor signs in with Google and goes through setup ----
  const html3 = html.replace('window.DEACON_CONFIG = { relayUrl: "" }', 'window.DEACON_CONFIG = { relayUrl: "' + RELAY + '", googleClientId: "cid.apps.googleusercontent.com" }');
  const calls3 = [];
  const dom3 = new JSDOM(html3, {
    runScripts: 'dangerously', url: 'https://mjfavuzza-debug.github.io/deacon-dining/', virtualConsole: vc, pretendToBeVisual: true,
    beforeParse(w3) {
      const RealDate = w3.Date; const fixed = new RealDate(2026, 10, 16, 18, 30).getTime();
      w3.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } };
      w3.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
      w3.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
      w3.google = { accounts: { id: { initialize(o) { w3.__gcb = o.callback; }, renderButton(el) { el.innerHTML = '<button id="fake-google">Continue with Google</button>'; } } } };
      w3.fetch = async (url, opts) => {
        calls3.push({ url, opts });
        if (/\/auth\/google$/.test(url)) return { ok: true, status: 200, json: async () => ({ session: 'sess.sig', user: { name: 'Demon Deacon', email: 'deacon@wfu.edu' }, profile: null, updatedAt: 0 }) };
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      };
    },
  });
  await wait(80);
  const w3 = dom3.window, d3 = w3.document;
  const t3 = (sel) => d3.querySelector(sel).textContent.replace(/\s+/g, ' ').trim();
  const click3 = (sel) => { const el = d3.querySelector(sel); assert.ok(el, 'missing ' + sel); el.click(); };
  assert.strictEqual(d3.querySelector('#onboard').hidden, false, 'setup opens on the first visit');
  assert.ok(d3.querySelector('#fake-google'), 'Google button is shown');
  await w3.__gcb({ credential: 'header.claims.sig' });
  await wait(30);
  assert.strictEqual(JSON.parse(calls3[0].opts.body).credential, 'header.claims.sig');
  assert.ok(/About you/.test(t3('#onboard')), 'goes to the profile step');
  assert.strictEqual(d3.querySelector('#ob-name').value, 'Demon Deacon', 'name comes from Google');
  // try to skip ahead without answering
  click3('[data-ob="next"]');
  assert.ok(/Add your age/.test(t3('#ob-err')));
  const fill = (id, v) => { d3.querySelector(id).value = v; d3.querySelector(id).dispatchEvent(new w3.Event('input', { bubbles: true })); };
  fill('#ob-age', '19'); fill('#ob-ft', '5'); fill('#ob-in', '10'); fill('#ob-lb', '170');
  click3('[data-ob-set="sex"][data-ob-val="male"]');
  click3('[data-ob-set="activity"][data-ob-val="active"]');
  click3('[data-ob-set="bodyType"][data-ob-val="athletic"]');
  click3('[data-ob-set="goal"][data-ob-val="cut"]');
  assert.ok(/2,350 calories/.test(t3('#ob-goals')) && /155g protein/.test(t3('#ob-goals')), t3('#ob-goals'));
  click3('[data-ob="next"]');
  assert.ok(/Plan your whole day/.test(t3('#onboard')));
  d3.querySelector('#ob-cal').value = 'https://example.com/not-a-calendar';
  click3('[data-ob="next"]');
  assert.ok(/Secret address/.test(t3('#ob-err')), 'bad calendar link is caught');
  d3.querySelector('#ob-cal').value = 'https://calendar.google.com/calendar/ical/me/private-1/basic.ics';
  click3('[data-ob="next"]');
  assert.ok(/What do you like to eat/.test(t3('#onboard')));
  click3('[data-ob-toggle="avoid"][data-ob-val="peanuts"]');
  click3('[data-ob-toggle="favPlaces"][data-ob-val="north"]');
  click3('[data-ob-toggle="avoidPlaces"][data-ob-val="pit"]');
  click3('[data-ob="next"]');
  assert.strictEqual(d3.querySelector('#onboard').hidden, true, 'setup closes');
  const st3 = JSON.parse(w3.localStorage.getItem('deaconplate.v1'));
  assert.deepStrictEqual([st3.goals.cal, st3.goals.protein, st3.profile.bodyType, st3.prefs.avoidPlaces[0], st3.prefs.favPlaces[0], st3.calUrl.slice(-9), st3.account.email], [2350, 155, 'athletic', 'pit', 'north', 'basic.ics', 'deacon@wfu.edu']);
  assert.ok(!/^The Pit/.test(t3('#pick h3')), 'the Pit is never the pick after skipping it');
  assert.ok(/All set, Demon/.test(t3('#messages')));
  await wait(1700);
  const saveCall = calls3.find((c) => /\/profile\/save$/.test(c.url));
  assert.ok(saveCall, 'profile is saved to the account');
  assert.strictEqual(saveCall.opts.headers.Authorization, 'Bearer sess.sig');
  const saved3 = JSON.parse(saveCall.opts.body).profile;
  assert.ok(saved3.profile && !('calUrl' in saved3) && !('account' in saved3) && !('ai' in saved3), 'calendar link, session and keys never leave the device');
  // settings shows the account
  click3('#open-settings');
  assert.ok(/Signed in with Google as deacon@wfu.edu/.test(t3('#account-box')));
  click3('[data-acct="signout"]');
  assert.ok(/as a guest/.test(t3('#account-box')));
  console.log('SETUP  : signed in, profile set, goals 2,350 cal / 155g, the Pit skipped, saved to account');

  // ---- fourth load: guest path, no relay configured ----
  const dom4 = new JSDOM(html, { runScripts: 'dangerously', url: 'https://mjfavuzza-debug.github.io/deacon-dining/', virtualConsole: vc, pretendToBeVisual: true,
    beforeParse(w4) { w4.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); }; w4.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); }; } });
  await wait(50);
  const d4 = dom4.window.document;
  assert.ok(/not turned on yet/.test(d4.querySelector('#gsi-btn').textContent), 'explains when Google sign-in is off');
  d4.querySelector('[data-ob="guest"]').click();
  assert.ok(/About you/.test(d4.querySelector('#onboard').textContent));
  assert.deepStrictEqual(errors, [], 'page errors: ' + errors.join('\n'));
  console.log('\npage test passed');
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });

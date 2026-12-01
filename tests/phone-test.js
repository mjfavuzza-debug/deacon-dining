// Meal plan, Grubhub, photo logging and phone tabs, in a pretend browser.
// Run with:  NODE_PATH=<folder with jsdom> node tests/phone-test.js
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs');
const assert = require('assert');
const dir = __dirname + '/../docs';
const RELAY = 'https://deacon-plate.example.workers.dev/';
(async () => {
  const html = fs.readFileSync(dir + '/index.html', 'utf8')
    .replace('<script src="config.js"></script>', () => '<script>window.DEACON_CONFIG = { relayUrl: "' + RELAY + '" };</script>')
    .replace('<script src="history-data.js"></script>', () => '<script>' + fs.readFileSync(dir + '/history-data.js', 'utf8') + '</script>')
    .replace('<script src="menu-data.js"></script>', () => '<script>window.MENU = ' + fs.readFileSync(__dirname + '/fixture-menu.json', 'utf8') + ';</script>')
    .replace('<script src="engine.js"></script>', () => '<script>' + fs.readFileSync(dir + '/engine.js', 'utf8') + '</script>')
    .replace('<script src="calendar.js"></script>', () => '<script>' + fs.readFileSync(dir + '/calendar.js', 'utf8') + '</script>')
    .replace('<script src="app.js"></script>', () => '<script>' + fs.readFileSync(dir + '/app.js', 'utf8') + '</script>');
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(String(e.stack || e)));
  const bodies = [];
  let answer = null;
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', url: 'https://example.test/', virtualConsole: vc, pretendToBeVisual: true,
    beforeParse(w) {
      w.localStorage.setItem('deaconplate.v1', JSON.stringify({ onboarded: true }));
      const RealDate = w.Date; const fixed = new RealDate(2026, 10, 16, 18, 30).getTime();
      w.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } };
      w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
      w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
      w.scrollTo = () => {};
      w.fetch = async (url, opts) => { const b = JSON.parse(opts.body); bodies.push(b); return { ok: true, status: 200, json: async () => ({ text: JSON.stringify(answer(b)) }) }; };
    },
  });
  const w = dom.window; const d = w.document;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const click = (sel) => { const el = d.querySelector(sel); assert.ok(el, 'missing ' + sel); el.click(); };
  const t = (sel) => d.querySelector(sel).textContent.replace(/\s+/g, ' ').trim();
  const st = () => JSON.parse(w.localStorage.getItem('deaconplate.v1'));
  await wait(50);

  // Wallet: pick Base, full amounts
  assert.ok(/Set up my meal plan/.test(t('#wallet')));
  click('[data-w="setup"]');
  assert.ok(d.querySelector('#wallet-dlg').hasAttribute('open'));
  d.querySelector('#wp-plan').value = 'base';
  d.querySelector('#wp-plan').dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.strictEqual(d.querySelector('#wp-og-wrap').hidden, false, 'Base shows Old Golds');
  d.querySelector('input[name="wp-how"][value="fresh"]').checked = true;
  d.querySelector('#wallet-form').dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.strictEqual(d.querySelector('#wp-nums').hidden, true, 'full amounts need no typing');
  d.querySelector('#wallet-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  assert.deepStrictEqual([st().wallet.meals, st().wallet.oldGolds, st().wallet.dollars], [115, 70, 250]);
  assert.ok(/115 ?meal swipes left/.test(t('#wallet')) && /\$250\.00 ?Food Dollars/.test(t('#wallet')));
  console.log('WALLET :', t('#wallet').slice(0, 160));

  // Eating the Pit ticket uses one swipe
  click('#places [data-place="pit"]');
  assert.ok(/The Pit/.test(t('#pick h3')));
  click('#pick [data-eat]');
  assert.strictEqual(st().wallet.meals, 114);
  assert.ok(/Used 1 meal swipe \(114 left\)/.test(t('#messages')));

  // A Zick's dish asks how you paid; Old Gold comes off the Old Gold count
  d.querySelector('#b-loc').value = 'zicks';
  d.querySelector('#b-loc').dispatchEvent(new w.Event('change'));
  assert.ok(d.querySelector('#browse a.gh'), 'Grubhub button on Zick\'s');
  assert.strictEqual(d.querySelector('#browse a.gh').getAttribute('href'), 'https://www.grubhub.com/');
  click('#browse [data-add]');
  click('#messages [data-pay="oldgold"]');
  assert.strictEqual(st().wallet.oldGolds, 69);
  assert.strictEqual(st().wallet.meals, 114, 'retail did not use a meal swipe');
  assert.ok(!d.querySelector('#messages [data-pay]'), 'the question goes away once answered');

  // Food Dollars from the chat
  answer = () => ({ reply: 'Got it.', actions: [{ type: 'spend', what: 'dollars', amount: 6.75, place: "Zick's" }] });
  d.querySelector('#chat-input').value = 'spent 6.75 at zicks';
  d.querySelector('#chat-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await wait(30);
  assert.strictEqual(st().wallet.dollars, 243.25);
  assert.ok(/Meal plan \(Base\): 114 swipes left, 69 Old Golds, \$250\.00/.test(bodies[0].system), 'the AI knows the balance');

  // Photo: goes to the relay on the newest message only, comes back as a ticket to confirm, logs nothing by itself
  const before = st().days['2026-11-16'].log.length;
  answer = (b) => {
    const line = b.system.split('\n').find((l) => /\|Ancho-Lime Chicken\|/.test(l));
    return { reply: 'Looks like the ancho-lime chicken.', actions: [{ type: 'suggest_plate', title: 'From your photo', items: [{ n: Number(line.split('|')[0]), servings: 1 }] }] };
  };
  await w.DeaconPlate.send('', { url: 'data:image/jpeg;base64,aGk=', data: 'aGk=' });
  const pb = bodies[bodies.length - 1];
  assert.deepStrictEqual(pb.turns[pb.turns.length - 1].image, { media_type: 'image/jpeg', data: 'aGk=' });
  assert.ok(pb.turns.slice(0, -1).every((x) => !x.image));
  assert.ok(/\[photo of my food\]/.test(pb.turns[pb.turns.length - 1].text));
  assert.ok(d.querySelector('#messages img.snap'), 'photo shows in the chat');
  assert.ok(/From your photo/.test(t('#messages')) && /Ancho-Lime/.test(t('#messages')));
  assert.strictEqual(st().days['2026-11-16'].log.length, before, 'nothing logged until confirmed');
  assert.ok(!JSON.stringify(st()).includes('aGk='), 'the photo is not saved');
  const cards = d.querySelectorAll('#messages [data-eat]');
  cards[cards.length - 1].click();
  assert.strictEqual(st().days['2026-11-16'].log.length, before + 1);
  assert.strictEqual(st().wallet.meals, 114, 'La Sabrosa is not a swipe');
  assert.ok(d.querySelector('#messages [data-pay]'), 'asks how a La Sabrosa plate was paid');

  // Phone tabs
  click('#tabbar [data-tab="wallet"]');
  assert.strictEqual(d.body.dataset.tab, 'wallet');
  assert.ok(d.querySelector('#tabbar [data-tab="wallet"]').classList.contains('on'));
  click('#tabbar [data-tab="me"]');
  assert.ok(d.querySelector('#settings').hasAttribute('open'), 'Me opens settings');
  assert.ok(d.querySelector('#install-box').textContent.length > 10);
  assert.strictEqual(d.body.dataset.tab, 'wallet');

  // Undo a swipe from the wallet list
  click('#wallet .wlog [data-w="undo"]');
  assert.strictEqual(st().wallet.dollars, 250, 'undo the newest entry (the $6.75)');
  assert.deepStrictEqual(errors, [], 'page errors: ' + errors.join('\n'));
  console.log('PHOTO  :', t('#messages').slice(-180));
  console.log('\nphone test passed');
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });

'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

class FakeClassList {
  constructor() { this.set = new Set(); }
  add(...names) { names.forEach(name => this.set.add(name)); }
  remove(...names) { names.forEach(name => this.set.delete(name)); }
  toggle(name, force) {
    if (force === undefined) { this.set.has(name) ? this.set.delete(name) : this.set.add(name); return this.set.has(name); }
    if (force) this.set.add(name); else this.set.delete(name);
    return !!force;
  }
  contains(name) { return this.set.has(name); }
}

class FakeElement {
  constructor(tag = 'div', id = '') {
    this.tagName = tag.toUpperCase(); this.id = id; this.textContent = ''; this.hidden = false; this.disabled = false;
    this.title = ''; this.className = ''; this.dataset = {}; this.style = {}; this.children = []; this.attributes = {};
    this.listeners = {}; this.onclick = null; this.classList = new FakeClassList();
  }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'id') this.id = String(value); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }
  hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name); }
  removeAttribute(name) { delete this.attributes[name]; }
  toggleAttribute(name, force) {
    const on = force === undefined ? !this.hasAttribute(name) : !!force;
    if (on) this.setAttribute(name, ''); else this.removeAttribute(name);
    if (name === 'hidden') this.hidden = on;
    return on;
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  click() {
    if (this.disabled) return;
    const event = { target: this, preventDefault() {} };
    if (typeof this.onclick === 'function') this.onclick(event);
    for (const fn of this.listeners.click || []) fn(event);
  }
  focus() {}
  scrollIntoView() {}
  querySelector(selector) {
    if (!selector.startsWith('.')) return null;
    const cls = selector.slice(1);
    return this.children.find(child => (' ' + child.className + ' ').includes(' ' + cls + ' ')) || null;
  }
}

function setup() {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new FakeElement('div', id));
    return elements.get(id);
  };
  const body = new FakeElement('body');
  const dialog = new FakeElement('dialog');
  const document = {
    body,
    getElementById: get,
    createElement: tag => new FakeElement(tag),
    querySelector: selector => selector === '.cosmetics-dialog' ? dialog : null
  };
  const calls = { view: [], refresh: [], extras: [], copy: [], links: [], accountSite: [], notice: [], wardrobe: [], account: [] };
  const listeners = {};
  const window = {
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    dispatch(type, event) { for (const fn of listeners[type] || []) fn(event); },
    astral: {
      async copyText(text) { calls.copy.push(text); return copyResult; },
      async openShopLink(target) { calls.links.push(target); return linkResult; },
      async accountSite() { calls.accountSite.push(true); return { ok: true, value: true }; }
    }
  };
  let copyResult = { ok: true, value: true };
  let linkResult = { ok: true, value: true };
  const ctx = vm.createContext({
    window, document, console,
    state: { user: { uid: 'u1', nickname: 'StarWalker', status: 'active' }, appVersion: '1.2.3' },
    showView(view) { calls.view.push(view); body.dataset.view = view; },
    refreshExtras: async force => { calls.refresh.push(force); if (refreshError) throw Error(refreshError); },
    extrasCall: async (name, input) => {
      calls.extras.push({ name, input });
      if (name === 'cosmeticList') return cosmeticsData;
      throw Error('unexpected extrasCall: ' + name);
    },
    notice: message => calls.notice.push(message)
  });
  let refreshError = '';
  const cosmeticsData = {
    items: [
      { id: 'cape-1', kind: 'cape', name: 'Плащ зари', price: 0, enabled: true },
      { id: 'cape-2', kind: 'cape', name: 'Плащ тьмы', price: 600, enabled: true },
      { id: 'wings-1', kind: 'wings', name: 'Крылья ветра', price: 400, enabled: true },
      { id: 'wings-2', kind: 'wings', name: 'Крылья бездны', price: 900, enabled: true },
      { id: 'halo-1', kind: 'halo', name: 'Скрытый нимб', price: 500, enabled: false }
    ],
    owned: ['wings-1'],
    equipped: { cape: 'cape-1', uid: 'u1' }
  };
  get('accountButton').onclick = () => calls.account.push(true);
  get('wardrobeButton').onclick = () => calls.wardrobe.push(true);
  vm.runInContext(read('ui/shop.js'), ctx, { filename: 'ui/shop.js' });
  return {
    ctx, get, calls, window,
    setCopyResult: value => { copyResult = value; },
    setLinkResult: value => { linkResult = value; },
    setRefreshError: value => { refreshError = value; }
  };
}

test('shop markup wires the sidebar + control, Магазин tab and themed assets', () => {
  const html = read('ui/index.html');
  assert.match(html, /<button class="nav-item selected" id="homeNav"[\s\S]*?<button class="nav-item" id="shopNav">[\s\S]*?Магазин<\/button>[\s\S]*?<button class="nav-item" id="settingsNav">/);
  assert.match(html, /<div class="acoin-row">\s*<button id="acoinBadge"[\s\S]*?<button id="acoinTopUp"[^>]*aria-label="Пополнить Acoin">\+<\/button>\s*<\/div>/);
  assert.match(html, /<section id="shopView" hidden>/);
  assert.match(html, /id="shopTabAcoin"[\s\S]*?id="shopTabCosmetics"/);
  assert.match(html, /<link rel="stylesheet" href="collection\.css">\s*<link rel="stylesheet" href="shop\.css">/);
  assert.match(html, /<script src="collection\.js"><\/script>\s*<script src="shop\.js"><\/script>/);
});

test('shop external links and clipboard go through an allowlisted main-process IPC', () => {
  const main = read('src/main.cjs'), preload = read('src/preload.cjs');
  const allowlist = main.match(/const shopLinks=\{([^}]+)\};/);
  assert.ok(allowlist, 'shopLinks allowlist must exist');
  assert.match(allowlist[1], /donate:'https:\/\/pay\.cloudtips\.ru\/p\/e6302623'/);
  assert.match(allowlist[1], /telegram:'https:\/\/t\.me\/FadeVIPcommunity'/);
  assert.match(allowlist[1], /discord:'https:\/\/discord\.com\/invite\/Daa93fUsh3'/);
  assert.match(main, /handle\('openShopLink',async target=>\{const url=shopLinks\[target\];if\(!url\)throw Error/);
  assert.match(main, /shell\.openExternal\(url\)/);
  assert.match(main, /handle\('copyText',async text=>\{if\(typeof text!=='string'\|\|!text\.length\|\|text\.length>2000\)throw Error/);
  assert.match(main, /await clipboard\.writeText\(text\)/);
  assert.match(preload, /openShopLink:target=>ipcRenderer\.invoke\('astral:openShopLink',target\)/);
  assert.match(preload, /copyText:text=>ipcRenderer\.invoke\('astral:copyText',text\)/);
});

test('sidebar + opens the shop, renders packages and keeps the wallet balance on failures', () => {
  const s = setup();
  const packages = s.get('shopPackages').children;
  assert.deepEqual(packages.map(node => node.dataset.package), ['start', 'comfort', 'collection', 'legend']);
  assert.ok(packages[1].children[2].textContent.includes('500 Acoin'));
  assert.equal(s.get('shopOrder').hidden, true);

  s.get('acoinTopUp').click();
  assert.deepEqual(s.calls.view, ['shop']);
  assert.deepEqual(s.calls.refresh, [true]);
  assert.equal(s.get('shopBalance').textContent, '…');

  s.window.dispatch('astral-wallet', { detail: { balance: 4625, uid: 'u1' } });
  assert.equal(s.get('shopBalance').textContent, (4625).toLocaleString('ru-RU'));
  assert.match(s.get('shopAccountHint').textContent, /StarWalker/);

  s.window.dispatch('astral-wallet', { detail: { error: true, uid: 'u1' } });
  assert.equal(s.get('shopBalance').textContent, (4625).toLocaleString('ru-RU'));
  assert.match(s.get('shopWalletStatus').textContent, /Не удалось обновить баланс/);

  s.setRefreshError('offline');
  s.get('shopBalanceRefresh').click();
  return tick().then(tick).then(() => {
    assert.equal(s.get('shopBalance').textContent, (4625).toLocaleString('ru-RU'));
    assert.match(s.get('shopWalletStatus').textContent, /offline/);
  });
});

test('package selection builds an honest request that is copied but never credits Acoin', async () => {
  const s = setup();
  s.window.openShop('acoin');
  s.window.dispatch('astral-wallet', { detail: { balance: 200, uid: 'u1' } });
  const comfort = s.get('shopPackages').children[1];
  comfort.click();
  assert.equal(comfort.getAttribute('aria-pressed'), 'true');
  assert.equal(s.get('shopOrder').hidden, false);
  const order = s.get('shopOrderText').textContent;
  assert.match(order, /Комфорт/);
  assert.match(order, /500 Acoin/);
  assert.match(order, /StarWalker/);
  assert.match(order, /начисляется администрацией/);
  assert.equal(s.get('shopCopyOrder').disabled, false);
  assert.equal(s.get('shopCopyOrder').hidden, false);

  s.get('shopCopyOrder').click();
  await tick();
  assert.deepEqual(s.calls.copy, [order]);
  assert.match(s.get('shopOrderStatus').textContent, /скопирована/);
  assert.equal(s.get('shopBalance').textContent, (200).toLocaleString('ru-RU'));

  s.get('shopDonate').click();
  await tick();
  s.get('shopTelegram').click();
  await tick();
  s.get('shopDiscord').click();
  await tick();
  s.get('shopOrderTelegram').click();
  await tick();
  assert.deepEqual(s.calls.links, ['donate', 'telegram', 'discord', 'telegram']);
  assert.match(s.get('shopLinkStatus').textContent, /Ссылка открыта/);
  assert.match(s.get('shopOrderStatus').textContent, /Telegram открыт/);

  s.setLinkResult({ ok: false, error: 'Нет доступа к браузеру.' });
  s.get('shopDonate').click();
  await tick();
  assert.equal(s.get('shopLinkStatus').textContent, 'Нет доступа к браузеру.');

  s.setCopyResult({ ok: false, error: 'Буфер обмена недоступен.' });
  s.get('shopCopyOrder').click();
  await tick();
  assert.equal(s.get('shopOrderStatus').textContent, 'Буфер обмена недоступен.');
});

test('guest mode keeps Acoin read-only and sends the player to sign in', async () => {
  const s = setup();
  s.window.openShop('acoin');
  s.ctx.state = { user: null, appVersion: '1.2.3' };
  s.window.dispatch('astral-account-render', {});
  assert.equal(s.get('shopBalance').textContent, '—');
  assert.equal(s.get('shopLogin').hidden, false);
  assert.equal(s.get('shopOpenAccount').hidden, true);
  assert.match(s.get('shopAccountHint').textContent, /Гостевой режим не имеет доступа к Acoin/);

  s.get('shopPackages').children[0].click();
  assert.match(s.get('shopOrderText').textContent, /Войдите в аккаунт Astral/);
  assert.equal(s.get('shopCopyOrder').hidden, true);
  assert.equal(s.get('shopCopyOrder').disabled, true);
  assert.equal(s.get('shopOrderLogin').hidden, false);

  s.get('shopLogin').click();
  s.get('shopOpenWardrobe').click();
  assert.equal(s.calls.account.length, 2);
  assert.equal(s.calls.wardrobe.length, 0);
  assert.match(s.calls.notice[0], /Войдите в аккаунт/);

  s.ctx.state = { user: { uid: 'u2', nickname: 'Nova', status: 'pending' }, appVersion: '1.2.3' };
  s.window.dispatch('astral-account-render', {});
  assert.match(s.get('shopAccountHint').textContent, /ещё не подтверждён/);
  assert.equal(s.get('shopLogin').hidden, false);
});

test('cosmetics tab showcases the catalog and delegates buying to the existing wardrobe', async () => {
  const s = setup();
  s.window.openShop('acoin');
  s.get('shopTabCosmetics').click();
  await tick(); await tick(); await tick();
  assert.equal(s.get('shopTabCosmetics').getAttribute('aria-selected'), 'true');
  assert.equal(s.get('shopTabAcoin').getAttribute('aria-selected'), 'false');
  assert.equal(s.get('shopAcoinPanel').hidden, true);
  assert.equal(s.get('shopCosmeticsPanel').hidden, false);
  assert.ok(s.calls.extras.some(call => call.name === 'cosmeticList'));
  const grid = s.get('shopCosmeticsGrid');
  assert.equal(grid.children.length, 4);
  const byName = name => grid.children.find(card => card.children[1]?.textContent === name);
  assert.equal(byName('Плащ зари').children[2].textContent, '✓ Надето');
  assert.equal(byName('Крылья ветра').children[2].textContent, '✓ В коллекции');
  assert.equal(byName('Плащ тьмы').children[2].textContent, '600 Acoin');
  assert.match(s.get('shopCosmeticsStatus').textContent, /4 украшений в каталоге/);
  assert.match(s.get('shopCosmeticsStatus').textContent, /1 в твоей коллекции/);
  byName('Плащ тьмы').click();
  assert.equal(s.calls.wardrobe.length, 1);

  s.get('shopTabCosmetics').listeners.keydown[0]({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(s.get('shopTabAcoin').getAttribute('aria-selected'), 'true');
  assert.equal(s.get('shopAcoinPanel').hidden, false);

  s.get('shopTabCosmetics').click();
  await tick();
  s.get('shopCosmeticsRefresh').click();
  await tick(); await tick(); await tick();
  assert.ok(s.calls.extras.filter(call => call.name === 'cosmeticList').length >= 2);
});

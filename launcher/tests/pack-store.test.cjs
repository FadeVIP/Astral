'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PackStore } = require('../src/pack-store.cjs');
const { encode, decode, packPrice } = require('../src/catalog.cjs');

const BASE = 'https://firestore.googleapis.com/v1/projects/test/databases/(default)/documents';
const ROOT = BASE.replace('https://firestore.googleapis.com/v1/', '');
const within = async (promise, ms = 1000) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out waiting for pack refresh.')), ms); })
    ]);
  } finally { clearTimeout(timer); }
};

class Backend {
  constructor({ packs = [], owners = {}, wallets = {} } = {}) {
    this.packs = packs;
    this.owners = new Map(Object.entries(owners).map(([uid, ids]) => [uid, new Set(ids)]));
    this.wallets = new Map();
    for (const [uid, balance] of Object.entries(wallets)) this.wallets.set(uid, balance);
    this.walletVersions = new Map();
    this.requests = [];
    this.commits = [];
    this.lastCommit = null;
    this.failOwnership = false;
    this.failCommit = false;
    this.hook = null;
    const backend = this;
    this.auth = {
      session: { uid: 'u1', idToken: 'test-token' },
      signed: true, guest: false, status: 'active',
      publicUser() {
        if (!backend.auth.signed || !backend.auth.session?.uid) return null;
        return { uid: backend.auth.session.uid, nickname: 'Tester', guest: backend.auth.guest, status: backend.auth.status };
      },
      async requireAccess() {
        if (!backend.auth.signed || !backend.auth.session?.uid) throw Error('signed out');
        return this.publicUser();
      }
    };
    this.catalog = {
      base: BASE,
      auth: this.auth,
      packs,
      request: (route, options = {}) => this.request(route, options)
    };
    this.store = new PackStore(this.catalog);
  }
  setUser(uid) {
    this.auth.session = { uid, idToken: 'test-token' };
    this.auth.signed = true; this.auth.guest = false; this.auth.status = 'active';
  }
  logout() { this.auth.signed = false; this.auth.session = null; }
  ownerDocs(uid) {
    return [...(this.owners.get(uid) || [])].map(id => ({ name: `projects/test/databases/(default)/documents/packOwners/${uid}/items/${id}` }));
  }
  walletDoc(uid) {
    if (!this.wallets.has(uid) || this.wallets.get(uid) === null) return null;
    return {
      name: `projects/test/databases/(default)/documents/accountWallets/${uid}`,
      updateTime: 'w' + (this.walletVersions.get(uid) || 0),
      fields: encode({ balance: this.wallets.get(uid) }).mapValue.fields
    };
  }
  async request(route, options = {}) {
    this.requests.push({ route, options });
    if (this.hook) {
      const custom = await this.hook(route, options, () => this.respond(route, options));
      if (custom !== undefined) return custom;
    }
    return this.respond(route, options);
  }
  respond(route, options) {
    if (route === ':commit') return this.commit(options);
    if (route.startsWith('/packOwners/')) {
      const path = route.split('?')[0].slice('/packOwners/'.length).split('/');
      const uid = decodeURIComponent(path[0]);
      if (!this.owners.has(uid)) this.owners.set(uid, new Set());
      if (path.length === 2 && path[1] === 'items') {
        if (this.failOwnership) throw Error('ownership offline');
        return { documents: this.ownerDocs(uid) };
      }
      if (path.length === 3 && path[1] === 'items') {
        const id = decodeURIComponent(path[2]);
        if (!this.owners.get(uid).has(id)) return options.missing ? null : Promise.reject(Error('404'));
        return { name: `packOwners/${uid}/items/${id}`, fields: encode({ pack: id }).mapValue.fields };
      }
    }
    if (route.startsWith('/accountWallets/')) {
      if (this.failOwnership) throw Error('wallet offline');
      const uid = decodeURIComponent(route.slice('/accountWallets/'.length).split('?')[0]);
      const doc = this.walletDoc(uid);
      if (!doc) return options.missing ? null : Promise.reject(Error('404'));
      return doc;
    }
    if (route.startsWith('/launcherPacks/')) {
      const id = decodeURIComponent(route.slice('/launcherPacks/'.length).split('?')[0]);
      const pack = this.packs.find(item => item.id === id);
      if (!pack) return options.missing ? null : Promise.reject(Error('404'));
      const { id: ignored, ...packFields } = pack;
      const data = Object.fromEntries(Object.entries(packFields).filter(([, value]) => value !== undefined));
      return { name: `launcherPacks/${id}`, fields: encode(data).mapValue.fields };
    }
    throw Error('Unexpected request: ' + route);
  }
  commit(options) {
    if (this.failCommit) throw Error('commit denied');
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
    const writes = body?.writes || [];
    if (writes.length !== 2) throw Error('rules: purchase must be atomic');
    const relative = write => {
      const name = write?.update?.name || '';
      return name.startsWith(ROOT + '/') ? name.slice(ROOT.length + 1) : null;
    };
    const walletPath = relative(writes[0]);
    const ownerPath = relative(writes[1]);
    const walletMatch = /^accountWallets\/([^/]+)$/.exec(walletPath || '');
    if (!walletMatch) throw Error('rules: invalid wallet write');
    const uid = walletMatch[1];
    const walletFields = decode({ mapValue: { fields: writes[0].update.fields } });
    const keys = Object.keys(walletFields).sort();
    if (keys.join(',') !== 'balance,packPurchase') throw Error('rules: unexpected wallet fields');
    const pack = this.packs.find(item => item.id === walletFields.packPurchase);
    if (!pack || pack.published !== true) throw Error('rules: pack not available');
    let price;
    try { price = packPrice(pack.price); } catch { throw Error('rules: invalid pack price'); }
    if (!Number.isInteger(price) || price <= 0) throw Error('rules: pack is not paid');
    const hasWallet = this.wallets.has(uid) && this.wallets.get(uid) !== null;
    const before = hasWallet ? this.wallets.get(uid) : 0;
    if (!Number.isSafeInteger(walletFields.balance) || walletFields.balance < 0) throw Error('rules: invalid balance');
    if (walletFields.balance !== before - price) throw Error('rules: wrong debit');
    if (hasWallet) {
      if (writes[0].currentDocument?.updateTime !== 'w' + (this.walletVersions.get(uid) || 0)) throw Error('rules: stale wallet updateTime');
    } else if (writes[0].currentDocument?.exists !== false) throw Error('rules: new wallet precondition');
    if (ownerPath !== `packOwners/${uid}/items/${pack.id}`) throw Error('rules: ownership path mismatch');
    if (writes[1].currentDocument?.exists !== false) throw Error('rules: ownership precondition');
    const ownerFields = decode({ mapValue: { fields: writes[1].update.fields } });
    if (Object.keys(ownerFields).join(',') !== 'pack' || ownerFields.pack !== pack.id) throw Error('rules: ownership field mismatch');
    if (this.owners.get(uid)?.has(pack.id)) throw Error('rules: already owned');
    this.wallets.set(uid, walletFields.balance);
    this.walletVersions.set(uid, (this.walletVersions.get(uid) || 0) + 1);
    if (!this.owners.has(uid)) this.owners.set(uid, new Set());
    this.owners.get(uid).add(pack.id);
    this.lastCommit = { writes, walletFields, ownerFields, walletPath, ownerPath, updateTime: writes[0].currentDocument?.updateTime };
    this.commits.push(this.lastCommit);
    return {};
  }
}

const pack = (id, price, extra = {}) => ({ id, name: 'Сборка ' + id, price, published: true, ...extra });
const fixture = (options = {}) => {
  const backend = new Backend({
    packs: [pack('free-pack', 0), pack('paid-pack', 500), pack('other-paid', 250)],
    ...options
  });
  return backend;
};

test('refresh loads server ownership and balance and exposes only the active account cache', async () => {
  const backend = fixture({ owners: { u1: ['paid-pack'] }, wallets: { u1: 800 } });
  const { store, catalog } = backend;
  assert.equal(store.ownershipKnown(), false);
  assert.deepEqual(await store.refresh(), { owned: ['paid-pack'], balance: 800 });
  assert.equal(store.ownershipKnown(), true);
  assert.equal(store.has('paid-pack'), true);
  assert.equal(store.has('other-paid'), false);
  const user = catalog.auth.publicUser();
  assert.deepEqual(store.ownedFor(user), ['paid-pack']);
  assert.deepEqual(store.ownedFor({ ...user, uid: 'u2' }), []);
  assert.deepEqual(store.ownedFor({ ...user, status: 'pending' }), []);
  assert.deepEqual(store.ownedFor({ ...user, guest: true }), []);
  assert.equal(store.accessible(catalog.packs[0]), true);
  assert.equal(store.accessible(catalog.packs[1]), true);
  assert.equal(store.accessible(catalog.packs[2]), false);
  assert.equal(store.accessible(pack('hidden-paid', 500, { published: false })), false);
  assert.equal(store.price({ price: undefined }), 0);
  assert.equal(store.price({ price: 123 }), 123);
  assert.equal(store.price({ price: -1 }), null);
  const listRequest = backend.requests.find(item => item.route.includes('/packOwners/u1/items'));
  const walletRequest = backend.requests.find(item => item.route.startsWith('/accountWallets/u1'));
  assert.equal(listRequest.options.token, 'test-token');
  assert.equal(walletRequest.options.token, 'test-token');
  assert.equal(listRequest.options.token, walletRequest.options.token);
});

test('refresh clears cache for guests and signed-out sessions and reports known empty ownership', async () => {
  const backend = fixture({ owners: { u1: ['paid-pack'] }, wallets: { u1: 800 } });
  const { store, auth } = backend;
  await store.refresh();
  assert.equal(store.has('paid-pack'), true);
  auth.guest = true;
  assert.deepEqual(await store.refresh(), { owned: [], balance: null });
  assert.equal(store.uid, null);
  assert.equal(store.has('paid-pack'), false);
  assert.deepEqual(store.ownedFor(auth.publicUser()), []);
  assert.equal(store.ownershipKnown(), true);
  auth.guest = false;
  await store.refresh();
  assert.equal(store.has('paid-pack'), true);
  backend.logout();
  assert.deepEqual(await store.refresh(), { owned: [], balance: null });
  assert.equal(store.has('paid-pack'), false);
  assert.equal(store.ownershipKnown(), true);
  auth.status = 'pending';
  auth.signed = true;
  auth.session = { uid: 'u1', idToken: 'test-token' };
  assert.deepEqual(await store.refresh(), { owned: [], balance: null });
  assert.equal(store.ownershipKnown(), true);
});

test('failed refresh keeps the same account cache and marks a new account ownership unknown', async () => {
  const backend = fixture({ owners: { u1: ['paid-pack'], u2: ['other-paid'] }, wallets: { u1: 800, u2: 100 } });
  const { store } = backend;
  await store.refresh();
  backend.failOwnership = true;
  assert.deepEqual(await store.refresh(), { owned: ['paid-pack'], balance: 800, error: true });
  assert.equal(store.has('paid-pack'), true);
  assert.equal(store.ownershipKnown(), true);
  assert.deepEqual(store.ownedFor({ uid: 'u2', status: 'active', guest: false }), []);
  backend.setUser('u2');
  assert.equal(store.ownershipKnown(), false);
  assert.deepEqual(await store.refresh(), { owned: [], balance: null, error: true });
  assert.equal(store.uid, null);
  assert.equal(store.ownershipKnown(), false);
  assert.equal(store.has('paid-pack'), false);
  assert.equal(store.has('other-paid'), false);
  assert.deepEqual(store.ownedFor(backend.auth.publicUser()), []);
  backend.failOwnership = false;
  assert.deepEqual(await store.refresh(), { owned: ['other-paid'], balance: 100 });
  assert.equal(store.ownershipKnown(), true);
  assert.equal(store.has('other-paid'), true);
  assert.equal(store.has('paid-pack'), false);
});

test('a stale refresh for a previous account cannot overwrite the new account state', async () => {
  const backend = fixture({ owners: { u1: ['paid-pack'], u2: ['other-paid'] }, wallets: { u1: 800, u2: 100 } });
  const { store } = backend;
  let release, capturedResolve;
  const gate = new Promise(resolve => { release = resolve; });
  const captured = new Promise(resolve => { capturedResolve = resolve; });
  let capturedOnce = false;
  backend.hook = async (route, options, next) => {
    if (!capturedOnce && route.startsWith('/packOwners/u1/items') && route.includes('pageSize=')) {
      capturedOnce = true;
      const response = await next();
      capturedResolve();
      await gate;
      return response;
    }
  };
  const first = store.refresh();
  await captured;
  backend.setUser('u2');
  assert.deepEqual(await within(store.refresh()), { owned: ['other-paid'], balance: 100 });
  assert.equal(store.has('other-paid'), true);
  release();
  const stale = await within(first);
  assert.equal(stale.owned.includes('paid-pack'), false);
  assert.equal(store.has('other-paid'), true);
  assert.equal(store.has('paid-pack'), false);
  assert.deepEqual(store.ownedFor(backend.auth.publicUser()), ['other-paid']);
  assert.equal(store.balance, 100);
});

test('a purchase invalidates an in-flight refresh and the following refresh returns fresh state', async () => {
  const backend = fixture({ wallets: { u1: 800 } });
  const { store } = backend;
  assert.deepEqual(await store.refresh(), { owned: [], balance: 800 });
  let release, capturedResolve, capturedOnce = false;
  const gate = new Promise(resolve => { release = resolve; });
  const captured = new Promise(resolve => { capturedResolve = resolve; });
  backend.hook = async (route, options, next) => {
    if (!capturedOnce && route.startsWith('/packOwners/u1/items') && route.includes('pageSize=')) {
      capturedOnce = true;
      const response = await next();
      capturedResolve();
      await gate;
      return response;
    }
  };
  const staleRefresh = store.refresh();
  await captured;
  const bought = await store.buy('paid-pack');
  assert.deepEqual(bought, { balance: 300, owned: ['paid-pack'], packId: 'paid-pack', price: 500 });
  assert.equal(store.has('paid-pack'), true);
  assert.equal(store.balance, 300);
  const freshRefresh = await within(store.refresh());
  assert.deepEqual(freshRefresh, { owned: ['paid-pack'], balance: 300 });
  release();
  await within(staleRefresh);
  assert.equal(store.has('paid-pack'), true);
  assert.equal(store.balance, 300);
  assert.deepEqual(store.ownedFor(backend.auth.publicUser()), ['paid-pack']);
});

test('requireOwned accepts free packs and verifies current catalog prices and live ownership', async () => {
  const backend = fixture({ owners: { u1: ['paid-pack'] }, wallets: { u1: 800 } });
  const { store, catalog } = backend;
  assert.equal(await store.requireOwned(catalog.packs[0]), true);
  assert.equal(backend.requests.length, 0);

  const other = catalog.packs[2];
  await assert.rejects(store.requireOwned(other), /Сначала приобретите сборку «Сборка other-paid» за 250 Acoin/);
  assert.equal(store.has('other-paid'), false);
  await assert.rejects(store.requireOwned({ ...other, price: 0 }), /Сначала приобретите сборку/);
  await assert.rejects(store.requireOwned(pack('hidden-pack', 0, { published: false })), /больше не опубликована/);
  await assert.rejects(store.requireOwned(pack('removed-pack', 0)), /больше не опубликована/);
  assert.equal(await store.requireOwned(catalog.packs[1]), true);
  assert.equal(store.has('paid-pack'), true);
  assert.equal(store.uid, 'u1');
  assert.equal(store.sessionUid(), 'u1');

  const astral = pack('astral', 0, { name: 'Astral RPG' });
  const former = backend.packs;
  backend.packs = [...former, astral];
  catalog.packs.push(astral);
  assert.equal(await store.requireOwned({ id: 'astral', name: 'Astral RPG', price: 0, published: true }), true);
  assert.equal(await store.requireOwned(astral), true);

  backend.logout();
  await assert.rejects(store.requireOwned(other), /Войдите в активный аккаунт|Сначала приобретите/);
  const guestStore = new PackStore(catalog);
  backend.auth.signed = true; backend.auth.guest = true;
  backend.auth.session = { uid: 'u1', idToken: 'test-token' };
  await assert.rejects(guestStore.requireOwned(other), /Войдите в активный аккаунт/);
});

test('buy atomically debits Acoin once and records ownership with preconditions', async () => {
  const backend = fixture({ wallets: { u1: 800 } });
  const { store } = backend;
  assert.deepEqual(await store.refresh(), { owned: [], balance: 800 });
  const result = await store.buy('paid-pack');
  assert.deepEqual(result, { balance: 300, owned: ['paid-pack'], packId: 'paid-pack', price: 500 });
  assert.equal(backend.wallets.get('u1'), 300);
  assert.equal(backend.owners.get('u1').has('paid-pack'), true);
  assert.equal(backend.commits.length, 1);
  const commit = backend.lastCommit;
  assert.equal(commit.walletPath, 'accountWallets/u1');
  assert.equal(commit.ownerPath, 'packOwners/u1/items/paid-pack');
  assert.deepEqual(commit.walletFields, { balance: 300, packPurchase: 'paid-pack' });
  assert.deepEqual(commit.ownerFields, { pack: 'paid-pack' });
  assert.equal(commit.updateTime, 'w0');
  assert.equal(commit.writes[1].currentDocument.exists, false);
  const commitRequest = backend.requests.find(item => item.route === ':commit');
  assert.equal(commitRequest.options.method, 'POST');
  assert.equal(commitRequest.options.token, 'test-token');
  const buyRequests = backend.requests.filter(item => item.route === ':commit');
  assert.equal(buyRequests.length, 1);
  assert.equal(store.has('paid-pack'), true);
  assert.equal(store.balance, 300);
  assert.equal(decode({ mapValue: { fields: encode({ balance: backend.wallets.get('u1') }).mapValue.fields } }).balance, 300);
});

test('buy rejects free, hidden, missing, invalid-price, already owned and unaffordable packs without writing', async () => {
  const backend = fixture({
    packs: [
      pack('free-pack', 0), pack('paid-pack', 500), pack('other-paid', 250),
      pack('hidden-paid', 500, { published: false }),
      pack('invalid-price', -5), pack('missing-price', undefined)
    ],
    owners: { u1: ['paid-pack'] }, wallets: { u1: 200 }
  });
  const { store } = backend;
  await store.refresh();
  const attempts = [
    ['../bad', /Сборка не найдена/],
    ['ab', /Сборка не найдена/],
    [5, /Сборка не найдена/],
    ['no-such-pack', /Сборка не найдена/],
    ['free-pack', /бесплатна/],
    ['missing-price', /бесплатна/],
    ['hidden-paid', /Сборка скрыта/],
    ['invalid-price', /Цена сборки недоступна/],
    ['other-paid', /Недостаточно Acoin: нужно 250, на балансе 200/],
    ['paid-pack', /уже приобретена/]
  ];
  for (const [id, pattern] of attempts) await assert.rejects(store.buy(id), pattern);
  assert.equal(backend.commits.length, 0);
  assert.equal(backend.wallets.get('u1'), 200);
  assert.deepEqual([...backend.owners.get('u1')], ['paid-pack']);

  const fresh = fixture({ wallets: { u1: 800 } });
  fresh.failCommit = true;
  await fresh.store.refresh();
  await assert.rejects(fresh.store.buy('paid-pack'), /commit denied/);
  assert.equal(fresh.wallets.get('u1'), 800);
  assert.equal(fresh.owners.get('u1').has('paid-pack'), false);
  assert.equal(fresh.store.has('paid-pack'), false);
  assert.equal(fresh.store.balance, 800);
  fresh.failCommit = false;
  assert.equal((await fresh.store.buy('paid-pack')).balance, 300);
});

test('buy without an existing wallet requires enough balance and rejects inactive accounts', async () => {
  const backend = fixture();
  const { store } = backend;
  await assert.rejects(store.buy('paid-pack'), /Недостаточно Acoin: нужно 500, на балансе 0/);
  assert.equal(backend.commits.length, 0);
  backend.auth.guest = true;
  await assert.rejects(store.buy('free-pack'), /Войдите в активный аккаунт/);
  backend.auth.guest = false; backend.auth.status = 'pending';
  await assert.rejects(store.buy('paid-pack'), /Войдите в активный аккаунт/);
  assert.equal(backend.commits.length, 0);
});

test('buy does not apply cached ownership when the account changes during commit', async () => {
  const backend = fixture({ wallets: { u1: 800 } });
  const { store } = backend;
  await store.refresh();
  backend.hook = async (route, options, next) => {
    if (route === ':commit') {
      const result = await next();
      backend.setUser('u2');
      return result;
    }
  };
  const result = await store.buy('paid-pack');
  assert.deepEqual(result, { balance: 300, owned: [], packId: 'paid-pack', price: 500 });
  assert.equal(backend.owners.get('u1').has('paid-pack'), true);
  assert.equal(store.has('paid-pack'), false);
  assert.equal(store.ownedFor(backend.auth.publicUser()).includes('paid-pack'), false);
  assert.equal(store.ownershipKnown(), false);
  const u1View = { uid: 'u1', status: 'active', guest: false };
  assert.deepEqual(store.ownedFor(u1View), []);
});

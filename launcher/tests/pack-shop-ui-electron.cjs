'use strict';
const { app } = require('electron');
app.disableHardwareAcceleration();
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const root = path.resolve(process.env.ASTRAL_SMOKE_APP || path.join(__dirname, '..'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'astral-pack-shop-ui-'));
app.setPath('userData', profile);
const builtin = require(path.join(root, 'pack.json'));
builtin.firebase.publicData = false;
const { encode, decode } = require(path.join(root, 'src/catalog.cjs'));

function makePack(id, name, price, updatedAt) {
  return {
    name: `projects/astral-524a1/databases/(default)/documents/launcherPacks/${id}`,
    updateTime: 't' + (++db.version),
    fields: encode({
      name, version: '1.0', description: 'Тестовая сборка для проверки покупки.',
      minecraft: '1.20.1', forge: '47.4.20', driveFileId: builtin.driveFileId,
      cover: 'forest', published: true, serverAddress: '', price,
      sha256: builtin.sha256, archiveBytes: builtin.archiveBytes, modCount: builtin.modCount,
      archivePrefix: '', java: builtin.java, forgeInstaller: builtin.forgeInstaller, updatedAt
    }).mapValue.fields
  };
}

const db = {
  version: 10,
  admin: true,
  packs: new Map(),
  owners: new Map([['ui-test', new Set()]]),
  wallet: { balance: 800, updateTime: 'w1' },
  commits: [],
  patchRequests: [],
  failCommit: false,
  decodeDoc(doc) { return doc ? decode({ mapValue: { fields: doc.fields } }) : null; }
};
db.packs.set('astral', makePack('astral', 'Astral RPG', 0, '2026-12-01T00:00:00.000Z'));
db.packs.set('free-pack', makePack('free-pack', 'Бесплатная сборка', 0, '2026-12-02T00:00:00.000Z'));
db.packs.set('paid-pack', makePack('paid-pack', 'Платная сборка', 500, '2026-12-03T00:00:00.000Z'));

function json(body, status = 200) { return Response.json(body, { status }); }

async function fakeFetch(url, options = {}) {
  const parsed = new URL(url);
  const marker = '/documents';
  const at = parsed.pathname.indexOf(marker);
  const route = parsed.pathname.slice(at + marker.length);
  const method = options.method || 'GET';
  const auth = options.headers?.Authorization || options.headers?.authorization || '';
  const body = options.body ? JSON.parse(options.body) : null;

  if (method === 'POST' && route === ':commit') {
    assert.equal(auth, 'Bearer fake-token', 'purchase commit must carry the account token');
    if (db.failCommit) return json({}, 403);
    const writes = body?.writes || [];
    if (writes.length !== 2) return json({}, 403);
    const rel = write => {
      const m = /\/documents\/(.+)$/.exec(write?.update?.name || '');
      return m ? m[1] : '';
    };
    const walletRel = rel(writes[0]), ownerRel = rel(writes[1]);
    if (walletRel !== 'accountWallets/ui-test' || !ownerRel.startsWith('packOwners/ui-test/items/')) return json({}, 403);
    const walletFields = decode({ mapValue: { fields: writes[0].update.fields } });
    const ownerFields = decode({ mapValue: { fields: writes[1].update.fields } });
    if (Object.keys(walletFields).sort().join(',') !== 'balance,packPurchase') return json({}, 403);
    const packId = walletFields.packPurchase;
    const packDoc = db.packs.get(packId);
    if (!packDoc) return json({}, 403);
    const pack = db.decodeDoc(packDoc);
    if (pack.published !== true || !Number.isSafeInteger(pack.price) || pack.price <= 0) return json({}, 403);
    const before = db.wallet ? db.wallet.balance : 0;
    if (!Number.isSafeInteger(walletFields.balance) || walletFields.balance < 0 || walletFields.balance !== before - pack.price) return json({}, 403);
    const cond = writes[0].currentDocument;
    if (db.wallet) {
      if (!cond || cond.updateTime !== db.wallet.updateTime) return json({}, 403);
    } else if (!cond || cond.exists !== false) return json({}, 403);
    if (db.owners.get('ui-test').has(packId)) return json({}, 403);
    if (ownerFields.pack !== packId || writes[1].currentDocument?.exists !== false) return json({}, 403);
    db.wallet.balance = walletFields.balance;
    db.wallet.updateTime = 'w' + (++db.version);
    db.owners.get('ui-test').add(packId);
    db.commits.push({ walletFields, ownerFields, walletRel, ownerRel, updateTime: cond.updateTime });
    return json({});
  }

  if (route === '/launcherAdmins/ui-test') return json({ fields: encode({ enabled: db.admin }).mapValue.fields });
  if (route === '/launcherAppearance/astral') return json({}, 404);

  if (route === '/launcherPacks' && method === 'GET') return json({ documents: [...db.packs.values()] });
  if (route.startsWith('/launcherPacks/')) {
    const id = route.slice('/launcherPacks/'.length);
    if (method === 'GET') {
      const doc = db.packs.get(id);
      return doc ? json(doc) : json({}, 404);
    }
    if (method === 'PATCH') {
      assert.equal(auth, 'Bearer fake-token', 'admin publish must carry the account token');
      const previous = db.packs.get(id);
      const cond = parsed.searchParams.get('currentDocument.updateTime');
      if (previous && cond && cond !== previous.updateTime) return json({}, 412);
      if (!previous && parsed.searchParams.get('currentDocument.exists') === 'false') { /* creating */ }
      const doc = {
        name: `projects/astral-524a1/databases/(default)/documents/launcherPacks/${id}`,
        updateTime: 't' + (++db.version),
        fields: body.fields
      };
      db.packs.set(id, doc);
      db.patchRequests.push({ id, data: db.decodeDoc(doc) });
      return json(doc);
    }
  }

  if (route === '/accountWallets/ui-test' && method === 'GET') {
    assert.equal(auth, 'Bearer fake-token');
    if (!db.wallet) return json({}, 404);
    return json({
      name: 'projects/astral-524a1/databases/(default)/documents/accountWallets/ui-test',
      updateTime: db.wallet.updateTime,
      fields: encode({ balance: db.wallet.balance }).mapValue.fields
    });
  }
  if (route === '/packOwners/ui-test/items' && method === 'GET') {
    assert.equal(auth, 'Bearer fake-token');
    return json({
      documents: [...db.owners.get('ui-test')].map(id => ({
        name: `projects/astral-524a1/databases/(default)/documents/packOwners/ui-test/items/${id}`,
        fields: encode({ pack: id }).mapValue.fields
      }))
    });
  }
  if (route.startsWith('/packOwners/ui-test/items/') && method === 'GET') {
    assert.equal(auth, 'Bearer fake-token');
    const id = route.slice('/packOwners/ui-test/items/'.length);
    if (!db.owners.get('ui-test').has(id)) return json({}, 404);
    return json({
      name: `projects/astral-524a1/databases/(default)/documents/packOwners/ui-test/items/${id}`,
      fields: encode({ pack: id }).mapValue.fields
    });
  }
  throw Error('Unexpected fake Firestore request: ' + method + ' ' + url);
}

const authModule = require(path.join(root, 'src/auth.cjs'));
authModule.AuthService = class {
  constructor() {
    this.fetcher = fakeFetch;
    this.session = { uid: 'ui-test', idToken: 'fake-token', refreshToken: 'fake-refresh' };
    this.member = { nickname: 'StarWalker', status: 'active' };
  }
  async restore() {}
  async refresh() {}
  async requireAccess() {
    if (!this.session?.uid) throw Error('signed out');
    return this.publicUser();
  }
  async gameUser() { return this.requireAccess(); }
  publicUser() {
    if (!this.session?.uid) return null;
    return { uid: this.session.uid, email: 'test@example.invalid', nickname: this.member?.nickname || 'StarWalker', status: this.member?.status || 'active' };
  }
  async logout() { this.session = null; }
};

fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
  directory: path.join(profile, 'game'), ramMB: 4096, selectedPack: 'astral', favorites: [], theme: 'star'
}));

const deadline = setTimeout(() => { console.error('PACK_SHOP_UI_TIMEOUT'); app.exit(1); }, 60000);

app.on('browser-window-created', (_, win) => {
  win.show = () => {};
  win.webContents.setBackgroundThrottling(false);
  let started = false;
  win.webContents.on('did-finish-load', async () => {
    if (started || !win.webContents.getURL().includes('index.html')) return;
    started = true;
    const js = code => win.webContents.executeJavaScript(code);
    const call = (name, ...args) => js(`window.astral[${JSON.stringify(name)}](${args.map(a => JSON.stringify(a)).join(',')})`);
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const waitFor = async (code, label = code) => {
      for (let i = 0; i < 160; i++) {
        if (await js(code)) return;
        await wait(50);
      }
      throw Error('UI did not reach: ' + label);
    };
    const plain = value => String(value).replace(/[\u00a0\u202f]/g, ' ');
    const shot = async name => {
      await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
      await wait(120);
      const dir = path.join(root, 'artifacts');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name), (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
    };
    const packState = async id => js(`(()=>{const c=document.querySelector('#packCards .pack-card[data-pack-id="${id}"]');if(!c)return null;const b=c.querySelector('.pack-card-buy');const p=c.querySelector('.pack-card-price');const f=c.querySelector('.pack-card-favorite');return {price:p?.textContent||'',owned:p?.classList.contains('is-owned')||false,locked:p?.classList.contains('is-locked')||false,buy:b?.textContent||null,selectDisabled:c.querySelector('.pack-card-select')?.disabled,favorite:f?.textContent||null,favoritePressed:f?.getAttribute('aria-pressed')||null,active:c.classList.contains('active')};})()`);

    try {
      await waitFor("typeof state !== 'undefined' && state && state.packs && state.packs.length === 3 && document.querySelectorAll('#packCards .pack-card').length === 3 && state.admin === true && state.user?.uid === 'ui-test'", 'initial catalog render');
      win.setOpacity(0);
      win.showInactive();

      const initial = (await call('state')).value;
      assert.deepEqual(initial.packs.map(p => p.id), ['paid-pack', 'free-pack', 'astral'], 'state packs are newest first');
      assert.deepEqual(initial.packs.map(p => p.price), [500, 0, 0]);
      assert.deepEqual(initial.ownedPacks, []);
      assert.equal(initial.pack.id, 'astral');
      assert.equal(JSON.stringify(initial).includes('fake-token'), false, 'state must not leak tokens');
      assert.equal((await js('document.body.innerHTML.includes("fake-token")')), false, 'DOM must not contain tokens');

      const cards = await js(`[...document.querySelectorAll('#packCards .pack-card')].map(c=>({tag:c.tagName,id:c.dataset.packId,name:c.querySelector('strong').textContent,price:c.querySelector('.pack-card-price')?.textContent||'',hasPrice:!!c.querySelector('.pack-card-price'),buy:c.querySelector('.pack-card-buy')?.textContent||null,favorite:c.querySelector('.pack-card-favorite')?.textContent||null}))`);
      assert.deepEqual(cards.map(c => c.id), ['paid-pack', 'free-pack', 'astral'], 'player cards are newest first');
      assert.deepEqual(cards.map(c => c.tag), ['ARTICLE', 'ARTICLE', 'ARTICLE']);
      assert.deepEqual(cards.map(c => c.name), ['Платная сборка', 'Бесплатная сборка', 'Astral RPG']);
      assert.deepEqual(cards.map(c => c.price), ['500 Acoin', '', '']);
      assert.deepEqual(cards.map(c => c.hasPrice), [true, false, false], 'free packs have no price label');
      assert.equal(cards[0].buy, 'Купить · 500 Acoin');
      assert.equal(cards[1].buy, null);
      assert.equal(cards[2].buy, null);
      assert.equal(cards[0].favorite, '☆');

      for (const theme of ['star', 'light', 'dark']) {
        await js(`document.getElementById('homeNav').click(); state.settings.theme='${theme}'; render();`);
        assert.equal(await js('document.body.dataset.theme'), theme);
        await shot('pack-shop-home-' + theme + '.png');
      }
      await js("document.getElementById('homeNav').click(); state.settings.theme='star'; render();");

      // Locked pack cards explain the price and the main process rejects direct selection as well.
      await js(`document.querySelector('#packCards .pack-card[data-pack-id="paid-pack"] .pack-card-select').click()`);
      await waitFor("document.getElementById('notice').textContent.includes('стоит 500 Acoin')");
      assert.match(await js("document.getElementById('notice').textContent"), /Нажмите «Купить»/);
      assert.equal((await call('state')).value.pack.id, 'astral');
      const blocked = await call('selectPack', 'paid-pack');
      assert.equal(blocked.ok, false);
      assert.match(blocked.error, /Сначала приобретите сборку «Платная сборка» за 500 Acoin/);
      assert.equal(db.commits.length, 0);

      // Favorites work on a locked paid pack and persist through the existing IPC/settings path.
      await js(`document.querySelector('#packCards .pack-card[data-pack-id="paid-pack"] .pack-card-favorite').click()`);
      await waitFor("state.settings.favorites.includes('paid-pack') && document.querySelector('#packCards .pack-card[data-pack-id=paid-pack] .pack-card-favorite').getAttribute('aria-pressed') === 'true'");
      let paidCard = await packState('paid-pack');
      assert.equal(paidCard.favorite, '★');
      assert.equal(paidCard.buy, 'Купить · 500 Acoin');
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8')).favorites, ['paid-pack']);
      await waitFor("document.querySelectorAll('.quick-packs button').length === 3", 'quick favorite buttons');
      const quick = await js(`[...document.querySelectorAll('.quick-packs button')].map(b=>b.textContent)`);
      assert.deepEqual(quick.map(t => t.replace(/^[★☆]\s*/, '')), ['Платная сборка', 'Бесплатная сборка', 'Astral RPG']);

      // Favoriting an older pack moves it above newer non-favorites everywhere the list appears.
      await js(`document.querySelector('#packCards .pack-card[data-pack-id="astral"] .pack-card-favorite').click()`);
      await waitFor("state.settings.favorites.includes('astral') && document.querySelector('#packCards .pack-card:first-child').dataset.packId === 'paid-pack' && document.querySelector('#packCards .pack-card:nth-child(2)').dataset.packId === 'astral'", 'favorites move to the front');
      assert.deepEqual((await call('state')).value.packs.map(p => p.id), ['paid-pack', 'astral', 'free-pack'], 'state packs put favorites first');
      assert.deepEqual((await js(`[...document.querySelectorAll('#packCards .pack-card')].map(c=>c.dataset.packId)`)), ['paid-pack', 'astral', 'free-pack']);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8')).favorites, ['paid-pack', 'astral']);
      await waitFor("document.querySelectorAll('.quick-packs button').length === 3", 'quick favorites reorder');
      const quickFav = await js(`[...document.querySelectorAll('.quick-packs button')].map(b=>b.textContent)`);
      assert.deepEqual(quickFav.map(t => t.replace(/^[★☆]\s*/, '')), ['Платная сборка', 'Astral RPG', 'Бесплатная сборка'], 'quick pack list puts favorites first');

      // The collection picker delegates to the same locked-card handler.
      await js(`document.querySelector('.pack-shelf .shelf-toolbar button:last-child').click()`);
      await waitFor("document.querySelector('.pack-picker').open");
      const picker = await js(`[...document.querySelectorAll('.pack-picker-grid button')].map(b=>({name:b.querySelector('strong').textContent,pressed:b.getAttribute('aria-pressed'),disabled:b.disabled}))`);
      assert.deepEqual(picker.map(p => p.name), ['Платная сборка', 'Astral RPG', 'Бесплатная сборка']);
      assert.equal(picker[0].disabled, false);
      await js(`document.querySelectorAll('.pack-picker-grid button')[0].click()`);
      await waitFor("!document.querySelector('.pack-picker').open");
      await waitFor("document.getElementById('notice').textContent.includes('стоит 500 Acoin')");
      assert.equal((await call('state')).value.pack.id, 'astral');

      // "Продолжить" surfaces the main-process refusal instead of failing silently.
      await js("state.settings.lastPlayed={id:'paid-pack',at:new Date().toISOString()};render()");
      await waitFor("document.querySelectorAll('.quick-packs button').length === 4");
      const continueText = await js(`[...document.querySelectorAll('.quick-packs button')].map(b=>b.textContent).find(t=>t.startsWith('Продолжить'))`);
      assert.equal(continueText, 'Продолжить: Платная сборка');
      await js(`[...document.querySelectorAll('.quick-packs button')].find(b=>b.textContent.startsWith('Продолжить')).click()`);
      await waitFor("document.getElementById('notice').textContent.includes('Сначала приобретите сборку')");
      assert.match(await js("document.getElementById('notice').textContent"), /Сначала приобретите сборку/);
      assert.equal((await call('state')).value.pack.id, 'astral');

      // Buying atomically debits Acoin once, records ownership and updates the cards without leaking anything.
      await js(`document.querySelector('#packCards .pack-card[data-pack-id="paid-pack"] .pack-card-buy').click()`);
      await waitFor("state.ownedPacks.includes('paid-pack') && !document.querySelector('#packCards .pack-card[data-pack-id=paid-pack] .pack-card-buy') && !state.busy", 'purchase to finish');
      assert.equal(db.commits.length, 1);
      assert.deepEqual(db.commits[0].walletFields, { balance: 300, packPurchase: 'paid-pack' });
      assert.deepEqual(db.commits[0].ownerFields, { pack: 'paid-pack' });
      assert.equal(db.commits[0].walletRel, 'accountWallets/ui-test');
      assert.equal(db.commits[0].ownerRel, 'packOwners/ui-test/items/paid-pack');
      assert.equal(db.wallet.balance, 300);
      assert.equal(db.owners.get('ui-test').has('paid-pack'), true);
      assert.match(await js("document.getElementById('notice').textContent"), /Сборка «Платная сборка» приобретена за 500 Acoin/);
      await waitFor("document.getElementById('acoinBalance').textContent === '300'", 'wallet badge refresh');
      paidCard = await packState('paid-pack');
      assert.deepEqual({ price: paidCard.price, owned: paidCard.owned, locked: paidCard.locked, buy: paidCard.buy, favorite: paidCard.favorite, favoritePressed: paidCard.favoritePressed }, { price: '✓ Куплена', owned: true, locked: false, buy: null, favorite: '★', favoritePressed: 'true' });

      const again = await call('packBuy', 'paid-pack');
      assert.equal(again.ok, false);
      assert.match(again.error, /уже приобретена/);
      assert.equal(db.commits.length, 1, 'no second debit for an owned pack');

      await js(`document.querySelector('#packCards .pack-card[data-pack-id="paid-pack"] .pack-card-select').click()`);
      await waitFor("state.pack.id === 'paid-pack' && document.querySelector('#packCards .pack-card[data-pack-id=paid-pack]').classList.contains('active')");
      assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8')).selectedPack, 'paid-pack');
      await shot('pack-shop-owned.png');

      // The collection picker selects newly owned packs through the real card button.
      await js(`document.querySelector('.pack-shelf .shelf-toolbar button:last-child').click()`);
      await waitFor("document.querySelector('.pack-picker').open");
      await js(`[...document.querySelectorAll('.pack-picker-grid button')].find(b=>b.querySelector('strong').textContent === 'Бесплатная сборка').click()`);
      await waitFor("state.pack.id === 'free-pack'");
      assert.equal(await js("document.querySelector('.pack-picker').open"), false);

      // Admin studio can price a free pack and make a paid pack free again.
      await js(`document.getElementById('adminNav').click()`);
      await waitFor("!document.getElementById('adminView').hidden && document.querySelectorAll('#adminPackList .admin-pack-item').length === 3 && !adminWorking");
      const adminItems = await js(`[...document.querySelectorAll('#adminPackList .admin-pack-item')].map(b=>({id:b.dataset.packId,text:b.textContent}))`);
      assert.deepEqual(adminItems.map(i => i.id), ['astral', 'paid-pack', 'free-pack']);
      assert.match(adminItems[1].text, /500 Acoin/);
      assert.doesNotMatch(adminItems[2].text, /Бесплатно|Acoin/);

      await js(`document.querySelector('.admin-pack-item[data-pack-id="free-pack"]').click()`);
      assert.deepEqual(await js(`({free:document.getElementById('packFree').checked,hidden:document.getElementById('packPriceField').hidden,disabled:document.getElementById('packPrice').disabled,value:document.getElementById('packPrice').value,publishDisabled:document.getElementById('publishPack').disabled})`), { free: true, hidden: true, disabled: true, value: '', publishDisabled: false });
      await js(`document.getElementById('packFree').click()`);
      await waitFor("!document.getElementById('packFree').checked");
      const requiredPrice = await js(`({hidden:document.getElementById('packPriceField').hidden,disabled:document.getElementById('packPrice').disabled,required:document.getElementById('packPrice').required,min:document.getElementById('packPrice').min,value:document.getElementById('packPrice').value,valid:document.getElementById('packForm').checkValidity()})`);
      assert.deepEqual(requiredPrice, { hidden: false, disabled: false, required: true, min: '1', value: '', valid: false });
      await js(`document.getElementById('publishPack').click()`);
      await wait(150);
      assert.equal(db.patchRequests.length, 0, 'browser validation blocks an empty price');
      assert.equal(await js('adminWorking'), false);
      assert.equal((await call('state')).value.packs.find(p => p.id === 'free-pack').price, 0);

      await js(`const price=document.getElementById('packPrice');price.value='350';price.dispatchEvent(new Event('input',{bubbles:true}))`);
      assert.equal(await js("document.getElementById('packForm').checkValidity()"), true);
      assert.equal(await js("document.getElementById('publishPack').disabled"), false);
      for (const theme of ['star', 'light', 'dark']) {
        await js(`document.body.dataset.theme='${theme}'`);
        await shot('pack-admin-price-' + theme + '.png');
      }
      await js("document.body.dataset.theme='star'");

      await js("document.getElementById('packForm').requestSubmit()");
      await waitFor("state.packs.find(p=>p.id==='free-pack').price===350 && !adminWorking", 'admin price publish');
      assert.equal(db.patchRequests.length, 1);
      assert.equal(db.patchRequests[0].id, 'free-pack');
      assert.equal(db.patchRequests[0].data.price, 350);
      assert.equal(db.patchRequests[0].data.published, true);
      assert.match(await js("document.getElementById('notice').textContent"), /Сборка опубликована/);
      assert.deepEqual((await call('state')).value.packs.map(p => p.id), ['paid-pack', 'astral', 'free-pack'], 'favorites stay above a newly updated non-favorite');
      let freeCard = await packState('free-pack');
      assert.equal(freeCard.price, '350 Acoin');
      assert.equal(freeCard.buy, 'Купить · 350 Acoin');
      assert.equal(freeCard.locked, true);
      assert.equal(freeCard.selectDisabled, false);
      await waitFor("document.querySelector('#adminPackList .admin-pack-item[data-pack-id=free-pack] small').textContent.includes('350 Acoin')");

      // Turn the already-owned paid pack back into a free pack.
      await js(`document.querySelector('.admin-pack-item[data-pack-id="paid-pack"]').click()`);
      assert.deepEqual(await js(`({free:document.getElementById('packFree').checked,hidden:document.getElementById('packPriceField').hidden,disabled:document.getElementById('packPrice').disabled,value:document.getElementById('packPrice').value,required:document.getElementById('packPrice').required,publishDisabled:document.getElementById('publishPack').disabled})`), { free: false, hidden: false, disabled: false, value: '500', required: true, publishDisabled: false });
      await js(`document.getElementById('packFree').click()`);
      await waitFor("document.getElementById('packFree').checked");
      assert.deepEqual(await js(`({hidden:document.getElementById('packPriceField').hidden,disabled:document.getElementById('packPrice').disabled,required:document.getElementById('packPrice').required})`), { hidden: true, disabled: true, required: false });
      await js("document.getElementById('packForm').requestSubmit()");
      await waitFor("state.packs.find(p=>p.id==='paid-pack').price===0 && !adminWorking", 'admin free publish');
      assert.equal(db.patchRequests.length, 2);
      assert.equal(db.patchRequests[1].id, 'paid-pack');
      assert.equal(db.patchRequests[1].data.price, 0);
      assert.deepEqual((await call('state')).value.ownedPacks, ['paid-pack'], 'making a pack free preserves ownership');
      paidCard = await packState('paid-pack');
      assert.deepEqual({ price: paidCard.price, owned: paidCard.owned, locked: paidCard.locked, buy: paidCard.buy }, { price: '', owned: false, locked: false, buy: null });
      assert.deepEqual((await call('state')).value.packs.map(p => p.id), ['paid-pack', 'astral', 'free-pack']);
      assert.equal(db.wallet.balance, 300, 'admin price edits never touch the wallet');

      clearTimeout(deadline);
      console.log('PACK_SHOP_UI_PASS: pricing, purchase, ownership, favorites, newest-first, picker, player hub, admin editor');
      app.exit(0);
    } catch (error) {
      clearTimeout(deadline);
      console.error('PACK_SHOP_UI_FAIL');
      console.error(error);
      app.exit(1);
      return;
    }
  });
});

require(path.join(root, 'src/main.cjs'));

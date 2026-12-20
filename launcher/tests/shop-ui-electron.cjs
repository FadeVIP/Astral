'use strict';
const electron = require('electron'), { app, clipboard } = electron;
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
app.disableHardwareAcceleration();
const root = path.resolve(process.env.ASTRAL_SMOKE_APP || path.join(__dirname, '..')), sourceRoot = path.resolve(__dirname, '..');
const packaged = !!process.env.ASTRAL_SMOKE_APP;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'astral-shop-ui-'));
app.setPath('userData', profile);
const opened = [];
electron.shell.openExternal = async url => { opened.push(url); };
const bundledCosmetics = JSON.parse(fs.readFileSync(path.join(root, 'assets/public-data/cosmetics.json'), 'utf8'));
const authModule = require(path.join(root, 'src/auth.cjs'));
authModule.AuthService = class extends authModule.AuthService {
  async restore() { this.session = { uid: 'ui-test', email: 'test@example.invalid', idToken: 'fake' }; this.member = { nickname: 'StarWalker', status: 'active' }; }
  async requireAccess() { return this.publicUser(); }
};
const cat = require(path.join(root, 'src/catalog.cjs'));
cat.CatalogService = class extends cat.CatalogService {
  constructor(...args) { super(...args); this.config = { ...this.config, publicData: false }; }
  async restore() {} async refresh() { return []; } async checkAdmin() { return false; }
  async request(route) {
    if (route.includes('accountWallets')) return { fields: { balance: { integerValue: '4625' } } };
    if (route.includes('accountSkins')) return null;
    if (route.startsWith('/cosmeticCatalog?')) return { documents: bundledCosmetics.documents };
    if (route.includes('cosmeticOwners')) return { documents: [] };
    if (route.includes('accountCosmetics')) return null;
    return null;
  }
};
const update = require(path.join(root, 'src/launcher-update.cjs'));
update.LauncherUpdater = class extends update.LauncherUpdater {
  constructor(options) { super({ ...options, supported: true }); }
  async startup() { this.set({ status: 'current', message: 'Установлена актуальная версия' }); return false; }
};
const timeout = setTimeout(() => { console.error('SHOP_UI_TIMEOUT'); app.exit(1); }, 30000);
app.on('browser-window-created', (_, win) => {
  win.show = () => {};
  win.webContents.on('did-finish-load', async () => {
    if (!win.webContents.getURL().includes('index.html')) return;
    try {
      win.setOpacity(0); win.showInactive();
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const js = code => win.webContents.executeJavaScript(code);
      const plain = value => value.replace(/[\u00a0\u202f]/g, ' ');
      await wait(1300);
      assert.equal(plain(await js("document.getElementById('acoinBalance').textContent")), '4 625');
      assert.equal(await js("!!document.getElementById('shopNav') && !!document.getElementById('acoinTopUp')"), true);

      // The + control next to the balance opens the shop without touching the wallet.
      await js("document.getElementById('acoinTopUp').click()");
      await wait(300);
      const openedShop = await js("({view:document.body.dataset.view,shop:!document.getElementById('shopView').hidden,home:document.getElementById('homeView').hidden,selected:document.getElementById('shopNav').classList.contains('selected'),current:document.getElementById('shopNav').getAttribute('aria-current'),balance:document.getElementById('shopBalance').textContent,rate:document.getElementById('shopRate')?.textContent.trim()||'',packages:document.querySelectorAll('.shop-package').length})");
      openedShop.balance = plain(openedShop.balance);
      assert.deepEqual(openedShop, { view: 'shop', shop: true, home: true, selected: true, current: 'page', balance: '4 625', rate: '1 Acoin = 1 Рубль', packages: 4 });
      assert.equal(await js("document.getElementById('shopOrder').hidden"), true);

      // Choosing a package creates a request; copying uses the clipboard IPC and never credits Acoin.
      await js("document.querySelector('.shop-package[data-package=comfort]').click()");
      await wait(150);
      const order = await js("document.getElementById('shopOrderText').textContent");
      assert.match(order, /Комфорт/); assert.match(order, /500 Acoin/); assert.match(order, /StarWalker/); assert.match(order, /начисляется администрацией/);
      assert.equal(await js("document.getElementById('shopOrder').hidden"), false);
      await js("document.getElementById('shopCopyOrder').click()");
      await wait(200);
      assert.equal((await clipboard.readText()).replace(/\r\n/g, '\n'), order.replace(/\r\n/g, '\n'));
      assert.match(await js("document.getElementById('shopOrderStatus').textContent"), /скопирована/);
      assert.equal(plain(await js("document.getElementById('shopBalance').textContent")), '4 625');

      // External links are allowlisted in the main process.
      await js("document.getElementById('shopDonate').click()"); await wait(120);
      await js("document.getElementById('shopTelegram').click()"); await wait(120);
      await js("document.getElementById('shopDiscord').click()"); await wait(120);
      await js("document.getElementById('shopOpenAccount').click()"); await wait(120);
      assert.deepEqual(opened, [
        'https://pay.cloudtips.ru/p/e6302623',
        'https://t.me/FadeVIPcommunity',
        'https://discord.com/invite/Daa93fUsh3',
        'https://astral-mine-web.vercel.app/account'
      ]);
      assert.deepEqual(await js("window.astral.openShopLink('https://evil.example/')"), { ok: false, error: 'Ссылка магазина недоступна.' });
      assert.equal(opened.length, 4);
      assert.equal((await js("window.astral.copyText('')")).ok, false);

      if (!packaged) fs.writeFileSync(path.join(sourceRoot, 'artifacts/shop-electron-acoin.png'), (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());

      // Cosmetics showroom loads the same catalog and opens the existing wardrobe dialog.
      await js("document.getElementById('shopTabCosmetics').click()");
      await wait(500);
      const cosmetics = await js("({selected:document.getElementById('shopTabCosmetics').getAttribute('aria-selected'),panel:!document.getElementById('shopCosmeticsPanel').hidden,status:document.getElementById('shopCosmeticsStatus').textContent,cards:document.querySelectorAll('.shop-cosmetic-card').length})");
      assert.equal(cosmetics.selected, 'true'); assert.equal(cosmetics.panel, true);
      assert.match(cosmetics.status, /120 украшений в каталоге/); assert.ok(cosmetics.cards > 0 && cosmetics.cards <= 16);
      if (!packaged) fs.writeFileSync(path.join(sourceRoot, 'artifacts/shop-electron-cosmetics.png'), (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
      await js("document.querySelector('.shop-cosmetic-card').click()");
      await wait(500);
      assert.equal(await js("document.querySelector('.cosmetics-dialog').open"), true);
      assert.equal(await js("document.querySelectorAll('.cosmetic-card').length"), 120);
      assert.match(await js("document.getElementById('cos-message').textContent"), /Примерьте предмет перед покупкой/);
      await js("document.getElementById('cos-close').click()");
      await wait(250);
      assert.equal(await js("document.querySelector('.cosmetics-dialog').open"), false);
      assert.equal(await js("document.body.dataset.view"), 'shop');

      // Existing navigation keeps working, including showView(false)/showView(true) and admin checks.
      await js("document.getElementById('settingsNav').click()"); await wait(100);
      assert.deepEqual(await js("({view:document.body.dataset.view,settings:!document.getElementById('settingsView').hidden,shop:document.getElementById('shopView').hidden,selected:document.getElementById('settingsNav').classList.contains('selected')})"), { view: 'settings', settings: true, shop: true, selected: true });
      await js("showView(false)"); await wait(60);
      assert.deepEqual(await js("({view:document.body.dataset.view,home:!document.getElementById('homeView').hidden,shop:document.getElementById('shopView').hidden,selected:document.getElementById('homeNav').classList.contains('selected'),current:document.getElementById('homeNav').getAttribute('aria-current')})"), { view: 'home', home: true, shop: true, selected: true, current: 'page' });
      await js("showView(true)"); await wait(60);
      assert.equal(await js("document.body.dataset.view"), 'settings');
      await js("state.admin=true;showView('admin')"); await wait(60);
      assert.deepEqual(await js("({view:document.body.dataset.view,admin:!document.getElementById('adminView').hidden,settings:document.getElementById('settingsView').hidden,selected:document.getElementById('adminNav').classList.contains('selected')})"), { view: 'admin', admin: true, settings: true, selected: true });
      await js("state.admin=false;showView('admin')"); await wait(60);
      assert.deepEqual(await js("({view:document.body.dataset.view,admin:document.getElementById('adminView').hidden,home:!document.getElementById('homeView').hidden})"), { view: 'home', admin: true, home: true });
      await js("showView(false)");

      // Themes and window widths keep the sidebar and the shop layout inside their bounds.
      await js("document.getElementById('adminNav').hidden=false");
      for (const theme of ['light', 'dark', 'star']) {
        await js(`state.settings.theme='${theme}';openShop('acoin')`);
        for (const width of [940, 1080, 1180, 1440]) {
          win.setSize(width, 790); await wait(120);
          const layout = await js(`(()=>{const boxes=[...document.querySelectorAll('.sidebar button')].filter(e=>e.offsetWidth).map(e=>e.getBoundingClientRect());const shop=document.getElementById('shopView'),rate=document.getElementById('shopRate').getBoundingClientRect(),bounds=shop.getBoundingClientRect();return {overflow:boxes.some(r=>r.left<0||r.right>innerWidth),overlap:boxes.some((a,i)=>boxes.slice(i+1).some(b=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)),page:document.documentElement.scrollWidth>innerWidth,shop:shop.scrollWidth>shop.clientWidth+1,rate:rate.left<bounds.left-1||rate.right>bounds.right+1}})()`);
          assert.deepEqual(layout, { overflow: false, overlap: false, page: false, shop: false, rate: false }, `layout ${theme} ${width}`);
        }
        win.setSize(1180, 790); await wait(120);
        await js("document.getElementById('shopView').scrollTop=0"); await wait(80);
        if (!packaged) fs.writeFileSync(path.join(sourceRoot, 'artifacts/shop-electron-' + theme + '.png'), (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
      }

      // Guests see the shop but cannot copy orders or refresh a balance they do not have.
      await js("state.user=null;render();openShop('acoin')"); await wait(200);
      const guest = await js("({balance:document.getElementById('shopBalance').textContent,loginHidden:document.getElementById('shopLogin').hidden,openHidden:document.getElementById('shopOpenAccount').hidden,hint:document.getElementById('shopAccountHint').textContent})");
      assert.equal(guest.balance, '—'); assert.equal(guest.loginHidden, false); assert.equal(guest.openHidden, true);
      assert.match(guest.hint, /Гостевой режим не имеет доступа к Acoin/);
      await js("document.querySelector('.shop-package[data-package=start]').click()"); await wait(100);
      const guestOrder = await js("({copyHidden:document.getElementById('shopCopyOrder').hidden,copyDisabled:document.getElementById('shopCopyOrder').disabled,loginHidden:document.getElementById('shopOrderLogin').hidden,text:document.getElementById('shopOrderText').textContent})");
      assert.equal(guestOrder.copyHidden, true); assert.equal(guestOrder.copyDisabled, true); assert.equal(guestOrder.loginHidden, false);
      assert.match(guestOrder.text, /Войдите в аккаунт Astral/);

      clearTimeout(timeout);
      console.log('SHOP_UI_PASS: + button, shop tabs, allowlisted links, clipboard, wardrobe, themes and widths');
      app.exit(0);
    } catch (error) { console.error(error); app.exit(1); }
  });
});
require(path.join(root, 'src/main.cjs'));

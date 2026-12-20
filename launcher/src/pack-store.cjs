'use strict';
const { encode, decode, packPrice } = require('./catalog.cjs');

const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const unpack = doc => doc ? decode({ mapValue: { fields: doc.fields } }) : null;
const priceLabel = value => Number(value).toLocaleString('ru-RU');

class PackStore {
  constructor(catalog) {
    this.catalog = catalog;
    this.uid = null;
    this.owned = new Set();
    this.balance = null;
    this.refreshing = null;
    this.refreshingUid = null;
    this.refreshingGeneration = null;
    this.generation = 0;
  }
  reset() { this.uid = null; this.owned = new Set(); this.balance = null; }
  user() {
    const user = this.catalog.auth?.publicUser?.();
    return user && !user.guest && user.status === 'active' ? user : null;
  }
  sessionUid() { return this.catalog.auth?.session?.uid || null; }
  ownershipKnown() {
    const user = this.user();
    return !user || (this.uid !== null && this.uid === user.uid && this.uid === this.sessionUid());
  }
  has(id) { return this.uid !== null && this.uid === this.sessionUid() && this.owned.has(id); }
  ownedFor(user) {
    return user && !user.guest && user.status === 'active' && this.uid === user.uid && this.uid === this.sessionUid() ? [...this.owned] : [];
  }
  price(pack) {
    try { return packPrice(pack?.price); }
    catch { return null; }
  }
  latest(pack) {
    const catalogPacks = this.catalog?.packs || [];
    const current = catalogPacks.find(p => p.id === pack?.id);
    if (pack?.id === 'astral') return current || pack;
    if (!current || current.published !== true) throw Error('Сборка больше не опубликована. Обновите каталог.');
    return current;
  }
  accessible(pack) {
    if (!pack || pack.published === false) return false;
    const price = this.price(pack);
    return price === 0 || (price !== null && this.has(pack.id));
  }
  async session() {
    await this.catalog.auth.requireAccess();
    const session = this.catalog.auth.session, user = this.user();
    if (!session?.uid || !user || session.uid !== user.uid) throw Error('Войдите в активный аккаунт Astral.');
    return session;
  }
  async list() {
    const session = await this.session();
    const [owned, wallet] = await Promise.all([
      this.catalog.request('/packOwners/' + encodeURIComponent(session.uid) + '/items?pageSize=1000', { token: session.idToken }),
      this.catalog.request('/accountWallets/' + encodeURIComponent(session.uid), { token: session.idToken, missing: true })
    ]);
    const ids = (owned?.documents || []).map(doc => doc.name.split('/').pop()).filter(id => ID.test(id));
    const balance = wallet ? Number(unpack(wallet)?.balance || 0) : 0;
    if (!Number.isSafeInteger(balance) || balance < 0) throw Error('Не удалось прочитать баланс Acoin.');
    return { owned: ids, balance };
  }
  async refresh() {
    const user = this.user(), uid = this.sessionUid();
    if (!user || !uid || user.uid !== uid) {
      this.generation++;
      this.reset();
      this.refreshing = null;
      this.refreshingUid = null;
      this.refreshingGeneration = null;
      return { owned: [], balance: null };
    }
    if (this.refreshing && this.refreshingUid === uid && this.refreshingGeneration === this.generation) return this.refreshing;
    const generation = ++this.generation;
    this.refreshingUid = uid;
    this.refreshingGeneration = generation;
    const current = uid => this.uid === uid && this.sessionUid() === uid && this.user()?.uid === uid;
    const run = (async () => {
      try {
        const result = await this.list();
        if (this.generation === generation && this.sessionUid() === uid && this.user()?.uid === uid) {
          this.uid = uid;
          this.owned = new Set(result.owned);
          this.balance = result.balance;
          return result;
        }
        return current(uid) ? { owned: [...this.owned], balance: this.balance } : { owned: [], balance: null };
      } catch {
        if (this.generation === generation && this.sessionUid() === uid && this.uid !== uid) this.reset();
        return { owned: current(uid) ? [...this.owned] : [], balance: current(uid) ? this.balance : null, error: true };
      }
    })().finally(() => {
      if (this.refreshing === run) { this.refreshing = null; this.refreshingUid = null; this.refreshingGeneration = null; }
    });
    this.refreshing = run;
    return run;
  }
  async requireOwned(value) {
    const pack = this.latest(value);
    const price = this.price(pack);
    if (price === null) throw Error('Цена сборки недоступна. Обновите каталог.');
    if (price === 0) return true;
    const user = this.user(), uid = this.sessionUid();
    if (!user || !uid || user.uid !== uid) throw Error('Войдите в активный аккаунт Astral, чтобы открыть платную сборку.');
    if (this.has(pack.id)) return true;
    const session = this.catalog.auth.session;
    const doc = await this.catalog.request('/packOwners/' + encodeURIComponent(uid) + '/items/' + encodeURIComponent(pack.id), { token: session.idToken, missing: true });
    if (!doc) throw Error(`Сначала приобретите сборку «${pack.name}» за ${priceLabel(price)} Acoin.`);
    if (this.sessionUid() !== uid) throw Error('Аккаунт сменился. Откройте сборку снова.');
    if (this.uid !== uid) { this.uid = uid; this.owned = new Set(); }
    this.owned.add(pack.id);
    return true;
  }
  async buy(value) {
    if (typeof value !== 'string' || !ID.test(value)) throw Error('Сборка не найдена.');
    const session = await this.session();
    const doc = await this.catalog.request('/launcherPacks/' + encodeURIComponent(value), { token: session.idToken, missing: true });
    if (!doc) throw Error('Сборка не найдена. Обновите каталог.');
    const pack = unpack(doc);
    if (pack?.published !== true) throw Error('Сборка скрыта из каталога.');
    let price;
    try { price = packPrice(pack.price); }
    catch { throw Error('Цена сборки недоступна. Обновите каталог.'); }
    if (price === 0) throw Error('Эта сборка бесплатна — её можно выбрать без покупки.');
    const wallet = await this.catalog.request('/accountWallets/' + encodeURIComponent(session.uid), { token: session.idToken, missing: true });
    const balance = wallet ? Number(unpack(wallet)?.balance || 0) : 0;
    if (!Number.isSafeInteger(balance) || balance < 0) throw Error('Не удалось прочитать баланс Acoin.');
    const existing = await this.catalog.request('/packOwners/' + encodeURIComponent(session.uid) + '/items/' + encodeURIComponent(value), { token: session.idToken, missing: true });
    if (existing) {
      if (this.uid === session.uid) this.owned.add(value);
      throw Error('Сборка уже приобретена.');
    }
    if (balance < price) throw Error(`Недостаточно Acoin: нужно ${priceLabel(price)}, на балансе ${priceLabel(balance)}.`);
    const root = this.catalog.base.replace('https://firestore.googleapis.com/v1/', '');
    const nextBalance = balance - price;
    await this.catalog.request(':commit', {
      method: 'POST', token: session.idToken,
      body: { writes: [
        { update: { name: root + '/accountWallets/' + session.uid, fields: encode({ balance: nextBalance, packPurchase: value }).mapValue.fields }, currentDocument: wallet ? { updateTime: wallet.updateTime } : { exists: false } },
        { update: { name: root + '/packOwners/' + session.uid + '/items/' + value, fields: encode({ pack: value }).mapValue.fields }, currentDocument: { exists: false } }
      ] }
    });
    if (this.sessionUid() !== session.uid) return { balance: nextBalance, owned: [], packId: value, price };
    // A refresh started before this purchase must not overwrite the committed ownership/balance.
    this.generation++;
    if (this.uid !== session.uid) { this.uid = session.uid; this.owned = new Set(); }
    this.owned.add(value);
    this.balance = nextBalance;
    return { balance: nextBalance, owned: [...this.owned], packId: value, price };
  }
}
module.exports = { PackStore, priceLabel };

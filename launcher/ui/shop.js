'use strict';
(() => {
  const el = id => document.getElementById(id);
  const PACKAGES = [
    { id: 'start', title: 'Старт', coins: 100, icon: '✦', note: 'Первый образ или небольшой запас' },
    { id: 'comfort', title: 'Комфорт', coins: 500, icon: '✧', note: 'Несколько украшений из коллекции' },
    { id: 'collection', title: 'Коллекция', coins: 1500, icon: '◈', note: 'Больше свободы в гардеробе' },
    { id: 'legend', title: 'Легенда', coins: 5000, icon: '★', note: 'Максимальный запас Acoin' }
  ];
  const LINKS = {
    donate: 'https://pay.cloudtips.ru/p/e6302623',
    telegram: 'https://t.me/FadeVIPcommunity',
    discord: 'https://discord.com/invite/Daa93fUsh3'
  };
  const COSMETIC_KINDS = { cape: 'Плащи', wings: 'Крылья', hat: 'Головные уборы', halo: 'Нимбы', aura: 'Эффекты' };
  let activeTab = 'acoin', selectedPackage = null;
  let walletBalance = null, walletError = false;
  let cosmetics = null, cosmeticsUid = null, cosmeticsLoading = false, cosmeticsError = '';

  function accountKind() {
    const user = state?.user;
    if (!user || user.guest) return 'guest';
    return user.status === 'active' ? 'active' : 'pending';
  }
  const isActive = () => accountKind() === 'active';
  const formatCoins = value => Number(value).toLocaleString('ru-RU');
  const setStatus = (id, text) => { const node = el(id); if (node) node.textContent = text || ''; };

  async function openLink(target, statusId = 'shopLinkStatus', successText = 'Ссылка открыта в браузере.') {
    const label = target === 'donate' ? 'CloudTips' : target === 'telegram' ? 'Telegram' : target === 'discord' ? 'Discord' : 'ссылку';
    setStatus(statusId, 'Открываем ' + label + '…');
    try {
      if (window.astral?.openShopLink) {
        const result = await window.astral.openShopLink(target);
        if (!result?.ok) throw Error(result?.error || 'Не удалось открыть ссылку.');
      } else if (LINKS[target]) {
        window.open(LINKS[target], '_blank', 'noopener,noreferrer');
      } else {
        throw Error('Ссылка недоступна.');
      }
      setStatus(statusId, successText);
    } catch (error) {
      setStatus(statusId, error?.message || 'Не удалось открыть ссылку.');
    }
  }

  async function openAccountSite() {
    setStatus('shopWalletStatus', 'Открываем личный кабинет…');
    try {
      if (window.astral?.accountSite) {
        const result = await window.astral.accountSite();
        if (!result?.ok) throw Error(result?.error || 'Не удалось открыть личный кабинет.');
      } else {
        throw Error('Личный кабинет доступен только в лаунчере.');
      }
      setStatus('shopWalletStatus', 'Личный кабинет открыт в браузере.');
    } catch (error) {
      setStatus('shopWalletStatus', error?.message || 'Не удалось открыть личный кабинет.');
    }
  }

  async function copyText(text) {
    if (window.astral?.copyText) {
      const result = await window.astral.copyText(text);
      if (!result?.ok) throw Error(result?.error || 'Не удалось скопировать текст.');
      return;
    }
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return; }
    const area = document.createElement('textarea');
    area.value = text; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.append(area); area.select();
    const copied = document.execCommand('copy');
    area.remove();
    if (!copied) throw Error('Не удалось скопировать текст.');
  }

  function renderBalance() {
    const balanceNode = el('shopBalance');
    if (!balanceNode) return;
    const active = isActive(), user = state?.user;
    balanceNode.textContent = active && walletBalance !== null ? formatCoins(walletBalance) : active && !walletError ? '…' : '—';
    const hint = el('shopAccountHint');
    if (hint) {
      hint.textContent = active
        ? `Баланс аккаунта ${user.nickname}. Acoin начисляет администрация Astral после подтверждения оплаты.`
        : accountKind() === 'pending'
          ? 'Доступ к аккаунту ещё не подтверждён. Войдите в аккаунт, чтобы увидеть баланс Acoin.'
          : 'Войдите в аккаунт Astral, чтобы пополнять Acoin и покупать косметику. Гостевой режим не имеет доступа к Acoin.';
    }
    el('shopLogin')?.toggleAttribute('hidden', active);
    el('shopOpenAccount')?.toggleAttribute('hidden', !active);
    const status = el('shopWalletStatus');
    if (status) {
      if (walletError && active) status.textContent = 'Не удалось обновить баланс. Показано последнее значение; нажмите ↻ для повтора.';
      else if (status.textContent === 'Не удалось обновить баланс. Показано последнее значение; нажмите ↻ для повтора.') status.textContent = '';
    }
  }

  function renderPackages() {
    const container = el('shopPackages');
    if (!container || container.dataset.ready === 'true') return;
    container.dataset.ready = 'true';
    container.replaceChildren();
    for (const pkg of PACKAGES) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'shop-package'; button.dataset.package = pkg.id;
      button.setAttribute('aria-pressed', String(selectedPackage?.id === pkg.id));
      const icon = document.createElement('span'); icon.className = 'shop-package-icon'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = pkg.icon;
      const name = document.createElement('strong'); name.textContent = pkg.title;
      const amount = document.createElement('span'); amount.className = 'shop-package-amount'; amount.textContent = formatCoins(pkg.coins) + ' Acoin';
      const note = document.createElement('small'); note.textContent = pkg.note;
      const cta = document.createElement('span'); cta.className = 'shop-package-cta'; cta.textContent = selectedPackage?.id === pkg.id ? 'Выбрано ✓' : 'Выбрать →';
      button.append(icon, name, amount, note, cta);
      button.onclick = () => {
        selectedPackage = pkg;
        setStatus('shopOrderStatus', '');
        updatePackages();
        renderOrder();
        el('shopOrder')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      };
      container.append(button);
    }
  }

  function updatePackages() {
    for (const button of el('shopPackages')?.children || []) {
      const on = button.dataset.package === selectedPackage?.id;
      button.setAttribute('aria-pressed', String(on));
      const cta = button.querySelector('.shop-package-cta');
      if (cta) cta.textContent = on ? 'Выбрано ✓' : 'Выбрать →';
    }
  }

  function orderText(pkg, active) {
    if (active) {
      const version = state?.appVersion ? `\nВерсия лаунчера: ${state.appVersion}` : '';
      return `Заявка на покупку Acoin\nПакет: «${pkg.title}» — ${formatCoins(pkg.coins)} Acoin\nИгровой ник: ${state.user.nickname}${version}\nAcoin начисляется администрацией после подтверждения оплаты.`;
    }
    return `Пакет: «${pkg.title}» — ${formatCoins(pkg.coins)} Acoin\nВойдите в аккаунт Astral, чтобы оформить заявку и получить Acoin на баланс профиля.`;
  }

  function renderOrder() {
    const panel = el('shopOrder');
    if (!panel) return;
    panel.hidden = !selectedPackage;
    if (!selectedPackage) return;
    const active = isActive();
    el('shopOrderText').textContent = orderText(selectedPackage, active);
    el('shopCopyOrder').hidden = !active;
    el('shopCopyOrder').disabled = !active;
    el('shopOrderLogin').hidden = active;
  }

  function featuredCosmetics(data) {
    const owned = new Set(data.owned || []), equipped = data.equipped || {};
    const all = (data.items || []).filter(item => item.enabled || owned.has(item.id));
    const picked = [];
    const add = item => { if (item && !picked.some(x => x.id === item.id)) picked.push(item); };
    for (const item of all) if (equipped[item.kind] === item.id) add(item);
    for (const kind of Object.keys(COSMETIC_KINDS)) {
      const list = all.filter(x => x.kind === kind).sort((a, b) => a.price - b.price);
      if (!list.length) continue;
      add(list[0]); add(list[Math.floor(list.length / 2)]); add(list[list.length - 1]);
    }
    return picked.slice(0, 16);
  }

  function renderEmpty(text) {
    const grid = el('shopCosmeticsGrid');
    if (!grid) return;
    grid.replaceChildren();
    const message = document.createElement('p');
    message.className = 'shop-empty'; message.textContent = text;
    grid.append(message);
  }

  function renderCosmetics() {
    const status = el('shopCosmeticsStatus'), grid = el('shopCosmeticsGrid');
    if (!status || !grid) return;
    if (!isActive()) {
      status.textContent = 'Войдите в аккаунт Astral, чтобы увидеть коллекцию и цены в Acoin.';
      renderEmpty('Войдите в аккаунт, чтобы примерять и покупать украшения.');
      return;
    }
    if (cosmeticsError && !cosmetics) {
      status.textContent = cosmeticsError;
      renderEmpty('Коллекция временно недоступна. Нажмите «Обновить коллекцию».');
      return;
    }
    if (!cosmetics) {
      status.textContent = 'Загружаем коллекцию…';
      return;
    }
    const data = cosmetics, owned = data.owned || [], equipped = data.equipped || {};
    const worn = Object.entries(equipped).filter(([kind, id]) => kind !== 'uid' && id).length;
    const catalogCount = (data.items || []).filter(item => item.enabled).length;
    status.textContent = `${catalogCount} украшений в каталоге · ${owned.length} в твоей коллекции · ${worn} надето${cosmeticsError ? ' · ' + cosmeticsError : ''}`;
    grid.replaceChildren();
    for (const item of featuredCosmetics(data)) {
      const card = document.createElement('button');
      card.type = 'button'; card.className = 'shop-cosmetic-card'; card.title = `Открыть гардероб · ${item.name}`;
      const canvas = document.createElement('canvas'); canvas.width = 220; canvas.height = 170;
      try { if (typeof CosmeticArt !== 'undefined') CosmeticArt.draw(canvas, [item], .55, false); } catch {}
      const name = document.createElement('strong'); name.textContent = item.name;
      const meta = document.createElement('small');
      const isEquipped = equipped[item.kind] === item.id, isOwned = owned.includes(item.id);
      meta.textContent = isEquipped ? '✓ Надето' : isOwned ? '✓ В коллекции' : item.price ? `${formatCoins(item.price)} Acoin` : 'Подарок Astral';
      if (isEquipped || isOwned) meta.classList.add('is-owned');
      card.append(canvas, name, meta);
      card.onclick = openWardrobe;
      grid.append(card);
    }
    if (!grid.children.length) renderEmpty('В каталоге пока нет украшений.');
  }

  async function loadCosmetics(force = true) {
    if (!isActive()) { cosmetics = null; cosmeticsUid = null; cosmeticsError = ''; renderCosmetics(); return; }
    const uid = state.user.uid;
    if (cosmeticsLoading) return;
    if (!force && cosmetics && cosmeticsUid === uid) { renderCosmetics(); return; }
    cosmeticsLoading = true; cosmeticsError = ''; renderCosmetics();
    try {
      const data = await extrasCall('cosmeticList');
      if (state?.user?.uid !== uid) return;
      cosmetics = data; cosmeticsUid = uid;
    } catch (error) {
      if (state?.user?.uid === uid) cosmeticsError = error?.message || 'Не удалось загрузить коллекцию.';
    } finally {
      cosmeticsLoading = false;
      if (state?.user?.uid === uid) renderCosmetics();
    }
  }

  function openWardrobe() {
    if (!isActive()) {
      if (typeof notice === 'function') notice('Войдите в аккаунт Astral, чтобы открыть гардероб.');
      el('accountButton')?.click();
      return;
    }
    el('wardrobeButton')?.click();
  }

  function setTab(tab) {
    activeTab = tab === 'cosmetics' ? 'cosmetics' : 'acoin';
    const acoinTab = el('shopTabAcoin'), cosmeticsTab = el('shopTabCosmetics');
    acoinTab?.setAttribute('aria-selected', String(activeTab === 'acoin'));
    cosmeticsTab?.setAttribute('aria-selected', String(activeTab === 'cosmetics'));
    acoinTab?.setAttribute('tabindex', activeTab === 'acoin' ? '0' : '-1');
    cosmeticsTab?.setAttribute('tabindex', activeTab === 'cosmetics' ? '0' : '-1');
    if (el('shopAcoinPanel')) el('shopAcoinPanel').hidden = activeTab !== 'acoin';
    if (el('shopCosmeticsPanel')) el('shopCosmeticsPanel').hidden = activeTab !== 'cosmetics';
    if (activeTab === 'cosmetics') loadCosmetics(false);
  }

  function renderShop() {
    renderBalance();
    renderPackages();
    updatePackages();
    renderOrder();
    if (activeTab === 'cosmetics') renderCosmetics();
  }

  function openShop(tab = 'acoin') {
    showView('shop');
    setTab(tab);
    renderShop();
    if (isActive()) {
      el('shopBalanceRefresh')?.setAttribute('aria-busy', 'true');
      try { Promise.resolve(refreshExtras(true)).catch(() => {}); } catch {}
    }
  }

  window.addEventListener('astral-wallet', event => {
    const detail = event?.detail || {};
    if (Object.prototype.hasOwnProperty.call(detail, 'balance')) {
      walletBalance = detail.balance;
      if (detail.balance === null) walletError = false;
      if (detail.balance !== null && detail.balance !== undefined) walletError = false;
    }
    if (detail.error) walletError = true;
    renderBalance();
    el('shopBalanceRefresh')?.removeAttribute('aria-busy');
  });

  window.addEventListener('astral-account-render', () => {
    if (!isActive()) {
      walletBalance = null; walletError = false;
      cosmetics = null; cosmeticsUid = null; cosmeticsError = '';
    }
    if (document.body.dataset.view === 'shop') {
      renderShop();
      if (activeTab === 'cosmetics') loadCosmetics(false);
    }
  });

  const cosmeticsDialog = document.querySelector('.cosmetics-dialog');
  if (cosmeticsDialog) cosmeticsDialog.addEventListener('close', () => {
    if (!isActive()) return;
    try { Promise.resolve(refreshExtras(true)).catch(() => {}); } catch {}
    if (document.body.dataset.view === 'shop' && activeTab === 'cosmetics') loadCosmetics(true);
  });

  el('acoinTopUp')?.addEventListener('click', () => openShop('acoin'));
  el('shopTabAcoin')?.addEventListener('click', () => setTab('acoin'));
  el('shopTabCosmetics')?.addEventListener('click', () => setTab('cosmetics'));
  for (const [id, tab] of [['shopTabAcoin', 'acoin'], ['shopTabCosmetics', 'cosmetics']]) {
    el(id)?.addEventListener('keydown', event => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      event.preventDefault();
      const next = tab === 'acoin' ? 'cosmetics' : 'acoin';
      setTab(next);
      el(next === 'acoin' ? 'shopTabAcoin' : 'shopTabCosmetics')?.focus();
    });
  }
  el('shopLogin')?.addEventListener('click', () => el('accountButton')?.click());
  el('shopOrderLogin')?.addEventListener('click', () => el('accountButton')?.click());
  el('shopBalanceRefresh')?.addEventListener('click', async () => {
    if (!isActive()) { setStatus('shopWalletStatus', 'Войдите в аккаунт Astral, чтобы обновить баланс.'); return; }
    walletError = false;
    setStatus('shopWalletStatus', 'Обновляем баланс…');
    el('shopBalanceRefresh').setAttribute('aria-busy', 'true');
    el('shopBalanceRefresh').disabled = true;
    try { await refreshExtras(true); }
    catch (error) { walletError = true; setStatus('shopWalletStatus', error?.message || 'Не удалось обновить баланс.'); }
    finally {
      el('shopBalanceRefresh').disabled = false;
      el('shopBalanceRefresh').removeAttribute('aria-busy');
      if (isActive() && walletBalance !== null && !walletError) setStatus('shopWalletStatus', 'Баланс обновлён.');
    }
  });
  el('shopOpenAccount')?.addEventListener('click', openAccountSite);
  el('shopDonate')?.addEventListener('click', () => openLink('donate', 'shopLinkStatus', 'CloudTips открыт в браузере. Спасибо за поддержку Astral!'));
  el('shopDonateTelegram')?.addEventListener('click', () => openLink('telegram'));
  el('shopTelegram')?.addEventListener('click', () => openLink('telegram'));
  el('shopDiscord')?.addEventListener('click', () => openLink('discord'));
  el('shopOrderTelegram')?.addEventListener('click', () => openLink('telegram', 'shopOrderStatus', 'Telegram открыт в браузере. Отправь скопированную заявку администрации.'));
  el('shopCopyOrder')?.addEventListener('click', async () => {
    if (!selectedPackage || !isActive()) return;
    try {
      await copyText(orderText(selectedPackage, true));
      setStatus('shopOrderStatus', 'Заявка скопирована. Отправь её администрации в Telegram или Discord.');
    } catch (error) {
      setStatus('shopOrderStatus', error?.message || 'Не удалось скопировать заявку.');
    }
  });
  el('shopOpenWardrobe')?.addEventListener('click', openWardrobe);
  el('shopCosmeticsRefresh')?.addEventListener('click', () => {
    if (!isActive()) { setStatus('shopCosmeticsStatus', 'Войдите в аккаунт Astral, чтобы увидеть коллекцию.'); return; }
    try { Promise.resolve(refreshExtras(true)).catch(() => {}); } catch {}
    loadCosmetics(true);
  });

  renderShop();
  window.openShop = openShop;
})();

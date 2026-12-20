'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
// A verified active profile may be used to start the game while Firebase or the data API is unreachable.
const OFFLINE_GRACE_MS = 14 * 24 * 3600 * 1000;
function incompleteResponse(isAuth=true){return Object.assign(new Error(isAuth?'Сервис входа Google вернул неполный ответ. Повторите попытку; сохранённый вход не удалён.':'Сервер Astral вернул неполный ответ. Повторите попытку; сохранённый вход не удалён.'),{code:'NETWORK',service:isAuth?'firebase-auth':'astral-data'});}

function authError(code) {
  const errors = {
    RESOURCE_EXHAUSTED: 'Firebase временно ограничил запросы (429). Сохранённый вход не потерян; повторим автоматически через несколько минут.',
    UNAVAILABLE: 'Firebase временно недоступен. Повторим восстановление входа автоматически.',
    EMAIL_EXISTS: 'Этот email уже зарегистрирован. Войдите или восстановите пароль.',
    INVALID_EMAIL: 'Проверьте адрес электронной почты.',
    INVALID_LOGIN_CREDENTIALS: 'Неверный email или пароль.',
    EMAIL_NOT_FOUND: 'Неверный email или пароль.',
    INVALID_PASSWORD: 'Неверный email или пароль.',
    USER_DISABLED: 'Аккаунт отключён администратором.',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'Слишком много попыток. Попробуйте позже.',
    OPERATION_NOT_ALLOWED: 'Регистрация по email пока не включена в Firebase.',
    INVALID_REFRESH_TOKEN: 'Сессия истекла. Войдите снова.',
    TOKEN_EXPIRED: 'Сессия истекла. Войдите снова.',
    USER_NOT_FOUND: 'Аккаунт больше не существует. Войдите снова.',
    PERMISSION_DENIED: 'Нет доступа к профилю Astral. Обратитесь к администратору.',
    WEAK_PASSWORD: 'Используйте более надёжный пароль: минимум 8 символов.'
  };
  return errors[code.split(' : ')[0]] || 'Не удалось выполнить запрос к Firebase. Попробуйте ещё раз.';
}
const GOOGLE_AUTH_HOSTS=['identitytoolkit.googleapis.com','securetoken.googleapis.com'];
function quotaPause(hostOrService){return GOOGLE_AUTH_HOSTS.includes(hostOrService)||hostOrService==='firebase-auth'?300000:60000;}
class AuthService {
  constructor(config, storage, fetcher = fetch) {
    this.config = config;
    this.storage = storage;
    const cooldown=new Map();
    this.fetcher=async(url,options)=>{
      const host=new URL(url).hostname;
      if((cooldown.get(host)||0)>Date.now()){const error=new Error(['identitytoolkit.googleapis.com','securetoken.googleapis.com'].includes(host)?authError('RESOURCE_EXHAUSTED'):'Сервер Astral временно ограничил запросы (429). Повторите через минуту.');error.code='RESOURCE_EXHAUSTED';error.httpStatus=429;error.service=GOOGLE_AUTH_HOSTS.includes(host)?'firebase-auth':'astral-data';throw error;}
      const response=await fetcher(url,options);
      // Google asks clients to back off for minutes; the Astral data API recovers faster. Retry-After wins when present.
      if(response.status===429){const retry=Number(response.headers?.get?.('retry-after'));cooldown.set(host,Date.now()+(Number.isFinite(retry)&&retry>0?Math.min(900,Math.max(10,retry))*1000:quotaPause(host)));}
      return response;
    };
    this.session = null;
    this.member = null;
    this.remember = false;
  }
  async request(url, { method = 'POST', body, token, form = false } = {}) {
    // Firebase Auth verifies identity; SQL serves account data.
    const documentBase = `https://firestore.googleapis.com/v1/projects/${this.config.projectId}/databases/(default)/documents`;
    if (this.config.dataApiUrl && (url === documentBase || url.startsWith(documentBase + '/') || url.startsWith(documentBase + ':'))) {
      const endpoint = new URL(this.config.dataApiUrl);
      if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error('Неверный адрес сервиса данных.');
      url = this.config.dataApiUrl.replace(/\/$/,'') + url.slice(documentBase.length);
    }
    const isAuth=['identitytoolkit.googleapis.com','securetoken.googleapis.com'].includes(new URL(url).hostname);
    let response;
    try {
      response = await this.fetcher(url, { method, redirect: 'error', signal: AbortSignal.timeout(isAuth ? 60000 : 150000), headers: {
        ...(body ? { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {})
      }, ...(body ? { body: form ? new URLSearchParams(body).toString() : JSON.stringify(body) } : {}) });
    } catch (error) { if(error.code==='RESOURCE_EXHAUSTED')throw error;const failure=new Error(isAuth?'Не удалось связаться с Firebase Auth — сервисом входа Google. Проверьте доступ к Google и повторите.':'Не удалось загрузить профиль с сервера Astral. Вход сохранён; повторите позже или используйте гостевой режим.');failure.code='NETWORK';failure.service=isAuth?'firebase-auth':'astral-data';throw failure; }
    let data;
    try{data=await response.json();}catch{if(response.ok)throw incompleteResponse(isAuth);data={};}
    if(response.ok&&(!data||typeof data!=='object'||Array.isArray(data)))throw incompleteResponse(isAuth);
    if (!response.ok) {
      const code = data.error?.status || data.error?.message || 'UNKNOWN';
      const message=isAuth?authError(response.status===429?'RESOURCE_EXHAUSTED':data.error?.message || code):response.status===429?'Сервер Astral временно ограничил запросы (429). Повторите через минуту.':response.status===401?'Сессия входа истекла. Войдите снова.':response.status===403?'Нет доступа к профилю Astral. Обратитесь к администратору.':'Не удалось загрузить данные Astral ('+response.status+'). Повторите позже.';
      const error = new Error(message);
      error.service=isAuth?'firebase-auth':'astral-data';
      error.code = code; error.httpStatus = response.status;
      throw error;
    }
    return data;
  }
  authURL(method) { return `https://identitytoolkit.googleapis.com/v1/accounts:${method}?key=${this.config.apiKey}`; }
  documentName(uid) { return `projects/${this.config.projectId}/databases/(default)/documents/members/${encodeURIComponent(uid)}`; }
  setGuest(nickname) {
    nickname=String(nickname||'').trim();
    if(!/^[A-Za-z0-9_]{3,16}$/.test(nickname))throw Error('Ник: 3–16 латинских букв, цифр или _.');
    this.guest={nickname,status:'guest',guest:true};this.session=null;this.member=null;this.restorePending=false;
    return this.publicUser();
  }
  async gameUser() {
    if (this.guest) return {...this.guest};
    try { return await this.requireAccess({forceRefresh:true}); }
    catch (error) {
      // Only a connectivity/quota failure may fall back. A blocked, expired or deleted account never does.
      const offline = this.offlineUser(error);
      if (!offline) throw error;
      return offline;
    }
  }
  offlineUser(error) {
    const transient = error?.code === 'NETWORK' || error?.code === 'RESOURCE_EXHAUSTED' || error?.httpStatus === 429 || error?.httpStatus >= 500;
    const p = this.profile;
    if (!transient || !this.session?.refreshToken || !p || p.status !== 'active') return null;
    if (this.session.uid && this.session.uid !== p.uid) return null;
    if (!/^[A-Za-z0-9_]{3,16}$/.test(p.nickname || '') || !(Date.now() - p.verifiedAt <= OFFLINE_GRACE_MS) || p.verifiedAt > Date.now() + 60000) return null;
    return { uid: p.uid, email: p.email, nickname: p.nickname, status: 'active', offline: true };
  }
  publicUser() {
    if(this.guest)return {...this.guest};
    if (!this.session?.uid || !this.session?.email) return null;
    return { uid: this.session.uid, email: this.session.email, nickname: this.member?.nickname || this.session.nickname || 'Игрок', status: this.member?.status || (this.restorePending?(this.offlineUser({code:'NETWORK'})?'offline':'unavailable'):'pending') };
  }
  async persist() {
    if (this.remember && this.session) await this.storage.save({ refreshToken: this.session.refreshToken, ...(this.profile && this.profile.uid === this.session.uid ? { profile: this.profile } : {}) });
    else await this.storage.clear();
  }
  async rememberProfile() {
    const s = this.session, m = this.member;
    if (!s?.uid || !s.email || !m) return;
    const previous = this.profile;
    this.profile = { uid: s.uid, email: s.email, nickname: m.nickname || s.nickname, status: m.status, verifiedAt: Date.now() };
    const changed = !previous || ['uid','email','nickname','status'].some(k => previous[k] !== this.profile[k]);
    // Bridge and social calls read the profile often; refresh the stored timestamp at most hourly.
    if (this.remember && (changed || Date.now() - (this.storedAt || 0) > 3600000)) { this.storedAt = Date.now(); await this.persist().catch(() => {}); }
  }
  async register({ email, password, nickname, remember = true }) {
    email = String(email || '').trim(); nickname = String(nickname || '').trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(nickname)) throw new Error('Ник: от 3 до 16 латинских букв, цифр или знаков _.');
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) throw new Error('Пароль должен содержать от 8 до 128 символов.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Введите корректный email.');
    const result = await this.request(this.authURL('signUp'), { body: { email, password, returnSecureToken: true } });
    this.acceptSession(result, nickname); this.remember = remember === true;
    await this.persist();
    // The Auth account survives a temporary Firestore error; a later login repairs the missing profile.
    await this.request(this.authURL('update'), { body: { idToken: this.session.idToken, displayName: nickname, returnSecureToken: false } });
    await this.ensureMember(nickname);
    return this.publicUser();
  }
  acceptSession(data, nickname) {
    if(!data||!['localId','email','idToken','refreshToken'].every(key=>typeof data[key]==='string'&&data[key].length))throw incompleteResponse();
    this.guest=null;
    this.member = null;
    if (this.profile?.uid !== data.localId) { this.profile = null; this.storedAt = 0; }
    this.session = { uid: data.localId, email: data.email, nickname: nickname || data.displayName || 'Игрок', idToken: data.idToken, refreshToken: data.refreshToken, expiresAt: Date.now() + Number(data.expiresIn || 3600) * 1000 };
  }
  async login({ email, password, nickname, remember = true }) {
    if (typeof email !== 'string' || typeof password !== 'string' || email.length > 254 || password.length > 128) throw new Error('Введите email и пароль.');
    const result = await this.request(this.authURL('signInWithPassword'), { body: { email: email.trim(), password, returnSecureToken: true } });
    this.acceptSession(result); this.remember = remember === true;
    await this.persist();
    try { await this.ensureMember(nickname || this.session.nickname); } catch(error) { this.deferProfile(error); throw error; }
    return this.publicUser();
  }
  deferProfile(error) {
    this.restorePending=error.httpStatus===429||error.httpStatus>=500||error.code==='NETWORK';
    this.restoreAt=Date.now()+(error.httpStatus===429?quotaPause(error.service):60000);
  }
  async restore() {
    this.restorePending=false;
    if (!this.session?.uid) {
      const saved = await this.storage.load();
      if (!saved?.refreshToken) return;
      const p = saved.profile;
      this.profile = p && typeof p.uid === 'string' && typeof p.email === 'string' && Number.isFinite(p.verifiedAt) ? { uid: p.uid, email: p.email, nickname: p.nickname, status: p.status, verifiedAt: p.verifiedAt } : null;
      // Restoring identity fields lets the UI offer offline play; every API call still refreshes the token first.
      this.session = { refreshToken: saved.refreshToken, expiresAt: 0, ...(this.profile ? { uid: this.profile.uid, email: this.profile.email, nickname: this.profile.nickname } : {}) };
      this.remember = true;
    }
    try { await this.refresh(); await this.ensureMember(); }
    catch (error) {
      const invalid=['INVALID_REFRESH_TOKEN','TOKEN_EXPIRED','USER_NOT_FOUND','USER_DISABLED'].includes(error.code);
      if(invalid){this.session=null;this.member=null;await this.storage.clear();}
      this.restorePending=!invalid&&(error.httpStatus===429||error.httpStatus>=500||error.code==='NETWORK');
      this.restoreAt=Date.now()+(error.httpStatus===429?quotaPause(error.service):60000);
      throw error;
    }
  }
  async refresh(force = false) {
    const session=this.session;
    if (!session) throw new Error('Войдите в аккаунт Astral, чтобы играть.');
    if (!force && session.expiresAt > Date.now() + 60000) return;
    if(this.refreshFlight?.session===session)return this.refreshFlight.promise;
    const flight={session};
    flight.promise=this.refreshSession(session).finally(()=>{if(this.refreshFlight===flight)this.refreshFlight=null;});
    this.refreshFlight=flight;
    return flight.promise;
  }
  async refreshSession(session) {
    if (!this.session) throw new Error('Войдите в аккаунт Astral, чтобы играть.');
    const result = await this.request(`https://securetoken.googleapis.com/v1/token?key=${this.config.apiKey}`, { form: true, body: { grant_type: 'refresh_token', refresh_token: session.refreshToken } });
    if(!['id_token','refresh_token','user_id'].every(key=>typeof result[key]==='string'&&result[key].length))throw incompleteResponse();
    const lookup = await this.request(this.authURL('lookup'), { body: { idToken: result.id_token } });
    if(this.session!==session)throw new Error('Аккаунт изменён во время обновления входа. Повторите действие.');
    const account = lookup.users?.[0];
    if(!account?.email)throw incompleteResponse();
    if (!account?.email || account.disabled) { await this.logout(); throw new Error('Аккаунт недоступен. Войдите снова.'); }
    Object.assign(session,{idToken:result.id_token,refreshToken:result.refresh_token,uid:result.user_id,expiresAt:Date.now()+Number(result.expires_in||3600)*1000,email:account.email,nickname:account.displayName||'Игрок'});
    await this.persist();
  }
  async getMember() {
    const session=this.session;
    if(!session)throw Error('Войдите в аккаунт Astral.');
    const doc = await this.request('https://firestore.googleapis.com/v1/' + this.documentName(session.uid), { method: 'GET', token: session.idToken });
    if(this.session!==session)throw Error('Аккаунт изменён. Повторите действие.');
    this.member = { nickname: doc.fields?.nickname?.stringValue, status: doc.fields?.status?.stringValue };
    await this.rememberProfile();
    return this.member;
  }
  async ensureMember(nickname = this.session?.nickname) {
    try { return await this.getMember(); }
    catch (error) { if (error.httpStatus !== 404) throw error; }
    if (typeof nickname !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(nickname)) throw new Error('Завершите игровой профиль: выберите ник Minecraft.');
    const safeName = nickname;
    try {
      await this.request(`https://firestore.googleapis.com/v1/projects/${this.config.projectId}/databases/(default)/documents:commit`, {
        token: this.session.idToken, body: { writes: [{ update: { name: this.documentName(this.session.uid), fields: {
          email: { stringValue: this.session.email }, nickname: { stringValue: safeName }, status: { stringValue: 'active' }
        } }, updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }], currentDocument: { exists: false } }, {
          update: { name: `projects/${this.config.projectId}/databases/(default)/documents/nicknames/${safeName.toLowerCase()}`, fields: { uid: { stringValue: this.session.uid } } }, currentDocument: { exists: false }
        }] }
      });
    } catch (error) {
      if (error.httpStatus !== 409) throw error;
      try { return await this.getMember(); }
      catch { throw new Error('Этот ник уже занят. Укажите другой ник в форме входа; аккаунт email уже создан.'); }
    }
    return this.getMember();
  }
  async requireAccess({forceRefresh=false}={}) {
    if(this.guest)throw Error('Эта функция доступна после входа в аккаунт Astral.');
    await this.refresh(forceRefresh);
    const member = await this.getMember();
    if (member.status !== 'active') throw new Error('Доступ к игре приостановлен. Обратитесь к администратору Astral.');
    return this.publicUser();
  }
  async resetPassword(email) {
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Сначала введите корректный email.');
    await this.request(this.authURL('sendOobCode'), { body: { requestType: 'PASSWORD_RESET', email: email.trim() } });
  }
  async logout() { this.profile=null;this.storedAt=0;this.guest=null;this.restorePending=false;this.session = null; this.member = null; this.remember = false; await this.storage.clear(); }
}
function secureTokenStorage(file, safeStorage) {
  return {
    async load() {
      if (!safeStorage.isEncryptionAvailable()) return null;
      try { return JSON.parse(safeStorage.decryptString(await fs.readFile(file))); }
      catch { return null; }
    },
    async save(value) {
      if (!safeStorage.isEncryptionAvailable()) return;
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file + '.tmp', safeStorage.encryptString(JSON.stringify(value)));
      await fs.rename(file + '.tmp', file);
    },
    async clear() { await fs.rm(file, { force: true }); }
  };
}
module.exports = { AuthService, secureTokenStorage, authError };

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AuthService } = require('../src/auth.cjs');
const config = { projectId: 'test-project', apiKey: 'test-key' };
const storage = () => ({ saved: null, async load() { return this.saved; }, async save(value) { this.saved = value; }, async clear() { this.saved = null; } });
function fixture(status = 'active') {
  const requests = []; let memberExists = false;
  const fetcher = async (url, options) => {
    requests.push({ url, body: options.body, headers: options.headers });
    if (/accounts:signUp|accounts:signInWithPassword/.test(url)) return Response.json({ localId: 'uid-one', email: 'one@example.invalid', idToken: 'id-token', refreshToken: 'refresh-token', expiresIn: '3600', displayName: 'PlayerOne' });
    if (url.includes('securetoken.')) return Response.json({ user_id: 'uid-one', id_token: 'fresh-token', refresh_token: 'rotated-refresh', expires_in: '3600' });
    if (url.includes('accounts:lookup')) return Response.json({ users: [{ localId: 'uid-one', email: 'one@example.invalid', displayName: 'PlayerOne' }] });
    if (url.includes('accounts:update')) return Response.json({});
    if (url.endsWith('documents:commit')) { memberExists = true; return Response.json({ writeResults: [] }); }
    if (!memberExists) return Response.json({ error: { status: 'NOT_FOUND' } }, { status: 404 });
    return Response.json({ fields: { nickname: { stringValue: 'PlayerOne' }, status: { stringValue: status } } });
  };
  const store = storage();
  return { auth: new AuthService(config, store, fetcher), requests, store };
}
test('Registration creates profile and nickname atomically, never persists a password', async () => {
  const { auth, requests, store } = fixture();
  await auth.register({ email: 'one@example.invalid', password: 'ExampleOnly123!', nickname: 'PlayerOne', remember: true });
  const commit = JSON.parse(requests.find(r => r.url.endsWith('documents:commit')).body);
  assert.equal(commit.writes.length, 2);
  assert.equal(commit.writes[0].update.fields.status.stringValue, 'active');
  assert.ok(commit.writes[1].update.name.endsWith('/nicknames/playerone'));
  assert.equal(store.saved.refreshToken, 'refresh-token');
  assert.deepEqual(Object.keys(store.saved).sort(), ['profile', 'refreshToken']);
  assert.deepEqual({ ...store.saved.profile, verifiedAt: 0 }, { uid: 'uid-one', email: 'one@example.invalid', nickname: 'PlayerOne', status: 'active', verifiedAt: 0 });
  assert.equal(JSON.stringify(auth.publicUser()).includes('token'), false);
  assert.equal(JSON.stringify(store.saved).includes('ExampleOnly'), false);
});
test('Launch access is denied while signed out, blocked, or unable to reach Firebase', async () => {
  const { auth } = fixture('blocked');
  await assert.rejects(auth.requireAccess(), /Войдите/);
  await auth.login({ email: 'one@example.invalid', password: 'ExampleOnly123!' });
  await assert.rejects(auth.requireAccess(), /приостановлен/);
  auth.fetcher = async () => { throw new Error('offline'); };
  await assert.rejects(auth.gameUser(), e=>e.code==='NETWORK'&&e.service==='firebase-auth');
});
test('Every launch refreshes server identity and reads current member status', async () => {
  const { auth, requests, store } = fixture();
  await auth.login({ email: 'one@example.invalid', password: 'ExampleOnly123!', remember: true });
  requests.length = 0;
  assert.equal((await auth.gameUser()).nickname, 'PlayerOne');
  assert.ok(requests.some(r => r.url.includes('securetoken.')));
  assert.ok(requests.some(r => r.url.includes('accounts:lookup')));
  assert.ok(requests.some(r => r.url.endsWith('/members/uid-one')));
  assert.equal(store.saved.refreshToken, 'rotated-refresh');
  await auth.logout();
  assert.equal(auth.publicUser(), null); assert.equal(store.saved, null);
});
test('Invalid Minecraft nick and short password are rejected before any network call', async () => {
  const { auth, requests } = fixture();
  await assert.rejects(auth.register({ email: 'one@example.invalid', password: 'ExampleOnly123!', nickname: 'bad name' }));
  await assert.rejects(auth.register({ email: 'one@example.invalid', password: 'short', nickname: 'PlayerOne' }));
  assert.equal(requests.length, 0);
});

test('quota failure preserves saved login and stops repeated requests to the same service',async()=>{
 const store=storage();store.saved={refreshToken:'saved'};let requests=0;
 const auth=new AuthService(config,store,async()=>{requests++;return Response.json({error:{status:'RESOURCE_EXHAUSTED',message:'Quota exceeded.'}},{status:429});});
 await assert.rejects(auth.restore(),/429/);assert.equal(auth.restorePending,true);assert.equal(store.saved.refreshToken,'saved');
 await assert.rejects(auth.restore(),/429/);assert.equal(requests,1);
 await auth.logout();assert.equal(auth.restorePending,false);assert.equal(store.saved,null);
});
test('unrelated HTTP 400 does not erase saved credentials',async()=>{
 const store=storage();store.saved={refreshToken:'saved'};
 const auth=new AuthService(config,store,async()=>Response.json({error:{message:'SOME_SERVICE_ERROR'}},{status:400}));
 await assert.rejects(auth.restore());assert.equal(store.saved.refreshToken,'saved');assert.equal(auth.restorePending,false);
});
test('expired refresh token is cleared and never retried automatically',async()=>{
 const store=storage();store.saved={refreshToken:'expired'};
 const auth=new AuthService(config,store,async()=>Response.json({error:{message:'INVALID_REFRESH_TOKEN'}},{status:400}));
 await assert.rejects(auth.restore());assert.equal(store.saved,null);assert.equal(auth.restorePending,false);
});
test('saved login recovers after quota cooldown without entering password',async t=>{
 const {auth,store}=fixture();await auth.login({email:'one@example.invalid',password:'ExampleOnly123!',remember:true});
 const original=auth.fetcher;let limited=true;
 const recovered=new AuthService(config,store,async(url,options)=>limited&&url.includes('firestore.googleapis.com')?Response.json({error:{status:'RESOURCE_EXHAUSTED'}},{status:429}):original(url,options));
 await assert.rejects(recovered.restore(),/429/);assert.equal(recovered.publicUser().status,'offline');assert.equal((await recovered.gameUser()).offline,true);assert.equal(recovered.restorePending,true);
 limited=false;const now=Date.now();t.mock.method(Date,'now',()=>now+300001);
 await recovered.restore();assert.equal(recovered.publicUser().nickname,'PlayerOne');assert.equal(recovered.restorePending,false);
});


test('saved active profile starts the game while login services are unreachable',async t=>{
 const {auth,store}=fixture();await auth.login({email:'one@example.invalid',password:'ExampleOnly123!',remember:true});
 const offline=new AuthService(config,store,async()=>{throw new Error('offline');});
 await assert.rejects(offline.restore(),e=>e.code==='NETWORK');
 assert.equal(offline.publicUser().status,'offline');
 const user=await offline.gameUser();assert.equal(user.nickname,'PlayerOne');assert.equal(user.offline,true);
 assert.equal(JSON.stringify(user).includes('token'),false);
 const now=Date.now();t.mock.method(Date,'now',()=>now+15*24*3600*1000);
 await assert.rejects(offline.gameUser(),e=>e.code==='NETWORK');assert.equal(offline.publicUser().status,'unavailable');
});
test('offline play is refused for blocked, signed-out or rejected accounts',async()=>{
 const blocked=fixture('blocked');await blocked.auth.login({email:'one@example.invalid',password:'ExampleOnly123!',remember:true});
 const a=new AuthService(config,blocked.store,async()=>{throw new Error('offline');});await a.restore().catch(()=>{});
 await assert.rejects(a.gameUser(),e=>e.code==='NETWORK');
 const ok=fixture();await ok.auth.login({email:'one@example.invalid',password:'ExampleOnly123!',remember:true});
 const saved=structuredClone(ok.store.saved);
 const denied=new AuthService(config,ok.store,async()=>Response.json({error:{message:'USER_DISABLED'}},{status:400}));
 await assert.rejects(denied.restore());await assert.rejects(denied.gameUser(),/Войдите/);
 ok.store.saved=saved;const forbidden=new AuthService(config,ok.store,async(url)=>url.includes('firestore')?Response.json({},{status:403}):ok.auth.fetcher(url,{}));
 await forbidden.restore().catch(()=>{});await assert.rejects(forbidden.gameUser(),/доступа/);
 await ok.auth.logout();assert.equal(ok.store.saved,null);
});
test('data API quota pause is short and honours Retry-After; Google pause stays long',async t=>{
 let calls=0;const auth=new AuthService(config,storage(),async url=>{calls++;return new Response('{}',{status:429,headers:url.includes('retry')?{'retry-after':'20'}:{}});});
 const now=Date.now();let clock=now;t.mock.method(Date,'now',()=>clock);
 await auth.fetcher('https://data.example.invalid/x',{});await assert.rejects(auth.fetcher('https://data.example.invalid/x',{}),e=>e.service==='astral-data');
 clock=now+61000;await auth.fetcher('https://data.example.invalid/x',{});assert.equal(calls,2);
 await auth.fetcher('https://retry.example.invalid/x',{});clock+=21000;await auth.fetcher('https://retry.example.invalid/x',{});assert.equal(calls,4);
 await auth.fetcher('https://securetoken.googleapis.com/v1/token',{});clock+=61000;await assert.rejects(auth.fetcher('https://securetoken.googleapis.com/v1/token',{}),e=>e.service==='firebase-auth');
});

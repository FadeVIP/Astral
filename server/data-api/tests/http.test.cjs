'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {PGlite}=require('@electric-sql/pglite');
const {DocumentStore,ROOT}=require('../store.cjs');const {createHandler}=require('../http.cjs');
const {encode}=require('../../../launcher/src/catalog.cjs');
test('HTTP gateway authenticates and never exposes another account',async t=>{
 const db=await PGlite.create();t.after(()=>db.close());const store=new DocumentStore(db);await store.initialize();
 const field=v=>({stringValue:v}),stamp=new Date().toISOString();
 await store.importSnapshot({project:'astral-524a1',documents:[['members/alice',{nickname:field('Alice'),status:field('active')}],['accountWallets/alice',{balance:{integerValue:'123'}}],['accountWallets/bob',{balance:{integerValue:'987'}}]].map(([p,fields])=>({name:ROOT+p,fields,createTime:stamp,updateTime:stamp}))},'a'.repeat(64));
 const token='a'.repeat(110),handler=createHandler({store,verifyToken:async v=>{if(v!==token)throw Error('invalid');return {uid:'alice',email:'alice@example.test',firebase:{sign_in_provider:'password'}};},origins:['https://astral-mine-mirror.onrender.com']});
 const server=http.createServer((req,res)=>handler(req,res).then(handled=>{if(!handled){res.writeHead(404);res.end();}}));await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port+'/api/v1/documents',headers={Authorization:'Bearer '+token};
 assert.equal((await fetch(base+'/members/alice',{headers})).status,503);
 await db.query(`UPDATE astral_control SET value='"sql"' WHERE key='authority'`);
 assert.equal((await fetch(base+'/accountWallets/alice')).status,403);
 assert.equal((await fetch(base+'/accountWallets/alice',{headers:{Authorization:'Bearer '+'x'.repeat(110)}})).status,401);
 assert.equal((await fetch(base+'/accountWallets/bob',{headers})).status,403);
 assert.equal((await (await fetch(base+'/accountWallets/alice',{headers})).json()).fields.balance.integerValue,'123');
 const list=await (await fetch(base+'/accountWallets',{headers})).json();assert.equal(list.documents.length,1);
 assert.equal((await fetch(base+'/accountWallets/alice',{headers:{...headers,Origin:'https://attacker.test'}})).status,403);
 assert.equal((await fetch(base+'/accountWallets/alice',{method:'PATCH',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({fields:{balance:{integerValue:'999999'}}})})).status,403);
});
test('HTTP pack ownership is private, missing docs are 404 and commits verify the price',async t=>{
 const db=await PGlite.create();t.after(()=>db.close());const store=new DocumentStore(db);await store.initialize();
 const stamp=new Date().toISOString();
 const make=(p,data)=>({name:ROOT+p,fields:encode(data).mapValue.fields,createTime:stamp,updateTime:stamp});
 await store.importSnapshot({project:'astral-524a1',documents:[
  make('members/alice',{email:'alice@example.test',nickname:'Alice',status:'active'}),
  make('members/bob',{email:'bob@example.test',nickname:'Bob',status:'active'}),
  make('accountWallets/alice',{balance:100}),make('accountWallets/bob',{balance:100}),
  make('launcherPacks/paid-pack',{published:true,price:50}),make('launcherPacks/paid-pack-2',{published:true,price:50}),make('packOwners/alice/items/owned-pack',{pack:'owned-pack'})
 ]},'a'.repeat(64));
 await db.query(`UPDATE astral_control SET value='"sql"' WHERE key='authority'`);
 const aliceToken='a'.repeat(110),bobToken='b'.repeat(110),users={[aliceToken]:{uid:'alice',email:'alice@example.test',firebase:{sign_in_provider:'password'}},[bobToken]:{uid:'bob',email:'bob@example.test',firebase:{sign_in_provider:'password'}}};
 const handler=createHandler({store,verifyToken:async v=>{if(users[v])return users[v];throw Error('invalid');},origins:[]});
 const server=http.createServer((req,res)=>handler(req,res).then(handled=>{if(!handled){res.writeHead(404);res.end();}}));await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port+'/api/v1/documents',ah={Authorization:'Bearer '+aliceToken},bh={Authorization:'Bearer '+bobToken};
 assert.equal((await fetch(base+'/packOwners/alice/items/missing-pack',{headers:ah})).status,404);
 assert.equal((await fetch(base+'/packOwners/alice/items/owned-pack',{headers:ah})).status,200);
 assert.equal((await fetch(base+'/packOwners/bob/items/paid-pack',{headers:ah})).status,403);
 assert.equal((await fetch(base+'/packOwners/alice/items/owned-pack')).status,403);
 const owned=await (await fetch(base+'/packOwners/alice/items',{headers:ah})).json();assert.deepEqual(owned.documents.map(d=>d.name.split('/').pop()),['owned-pack']);
 const wallet=await (await fetch(base+'/accountWallets/bob',{headers:bh})).json();
 const commit=async(balance,version=wallet.updateTime,packId='paid-pack')=>{
  const body={writes:[
   {update:{name:ROOT+'accountWallets/bob',fields:encode({balance,packPurchase:packId}).mapValue.fields},currentDocument:{updateTime:version}},
   {update:{name:ROOT+'packOwners/bob/items/'+packId,fields:encode({pack:packId}).mapValue.fields},currentDocument:{exists:false}}
  ]};
  return fetch(base+':commit',{method:'POST',headers:{...bh,'Content-Type':'application/json'},body:JSON.stringify(body)});
 };
 assert.equal((await commit(49)).status,403);
 assert.equal((await commit(50)).status,200);
 assert.equal((await fetch(base+'/packOwners/bob/items/paid-pack',{headers:bh})).status,200);
 const after=await (await fetch(base+'/accountWallets/bob',{headers:bh})).json();assert.equal(after.fields.balance.integerValue,'50');
 assert.equal((await commit(49,after.updateTime,'paid-pack-2')).status,403);
 const final=await (await fetch(base+'/accountWallets/bob',{headers:bh})).json();assert.equal(final.fields.balance.integerValue,'50');
});

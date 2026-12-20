'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {document}=require('../../../public-data.cjs');
test('public pack snapshot publishes price and excludes private fields',()=>{
 const doc=document('packs','paid-pack',{name:'Paid pack',published:true,price:500,driveFileId:'abcdefghij1234567890',sha256:'a'.repeat(64),uid:'private-user',balance:100,token:'secret'});
 assert.deepEqual(Object.keys(doc.fields).sort(),['driveFileId','name','price','published','sha256']);
 assert.equal(doc.fields.price.integerValue,'500');
 assert.equal(document('packs','legacy-pack',{published:true}).fields.price,undefined);
 assert.equal(document('packs','free-pack',{published:true,price:0}).fields.price.integerValue,'0');
});

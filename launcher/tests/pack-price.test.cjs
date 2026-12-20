'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { draft, normalize, encode, decode, packPrice, sortPacks, MAX_PRICE } = require('../src/catalog.cjs');
const builtin = require('../pack.json');

const input = {
  name: 'Price fixture', version: '1.0', description: 'Проверка цены', minecraft: '1.20.1', forge: '47.4.20',
  driveUrl: 'https://drive.google.com/file/d/' + builtin.driveFileId + '/view', cover: 'forest'
};

test('price is an optional whole number of Acoin from 0 to 1 000 000', () => {
  assert.equal(draft(input).price, 0);
  for (const price of [0, 1, 500, MAX_PRICE]) {
    const result = draft({ ...input, price });
    assert.equal(result.price, price);
    assert.equal(decode(encode(result)).price, price);
  }
  for (const price of [-1, 1.5, '500', NaN, Infinity, null, MAX_PRICE + 1, true]) {
    assert.throws(() => draft({ ...input, price }), /Цена сборки/);
    assert.throws(() => packPrice(price), /Цена сборки/);
  }
});

test('normalized packs keep price and legacy documents without a price stay free', () => {
  const paid = normalize('paid-build', { ...builtin, ...draft({ ...input, price: 750 }), archivePrefix: '', updatedAt: '2026-02-01T00:00:00.000Z' });
  assert.equal(paid.price, 750);
  const decoded = decode(encode(paid));
  assert.equal(decoded.price, 750);
  const { price, ...legacyFields } = paid;
  assert.equal(normalize('legacy-build', legacyFields).price, 0);
  assert.throws(() => normalize('bad-build', { ...legacyFields, price: -10 }), /Цена сборки/);
  assert.throws(() => normalize('bad-build', { ...legacyFields, price: MAX_PRICE + 1 }), /Цена сборки/);
});

test('packs sort newest first with a stable tie-break', () => {
  const pack = (id, updatedAt, name = id) => ({ id, name, updatedAt });
  const sorted = sortPacks([
    pack('c', '2026-01-01T00:00:00.000Z', 'Gamma'),
    pack('a', '2026-03-01T00:00:00.000Z', 'Alpha'),
    pack('b', '2026-02-01T00:00:00.000Z', 'Beta'),
    pack('z', 'not-a-date', 'Zeta'),
    pack('e', '2026-01-01T00:00:00.000Z', 'Delta'),
    pack('d', '2026-01-01T00:00:00.000Z', 'Delta')
  ]);
  assert.deepEqual(sorted.map(item => item.id), ['a', 'b', 'd', 'e', 'c', 'z']);
  assert.deepEqual(sortPacks(null), []);
  const sameName = sortPacks([pack('b', '2026-01-01T00:00:00.000Z', 'Same'), pack('a', '2026-01-01T00:00:00.000Z', 'Same')]);
  assert.deepEqual(sameName.map(item => item.id), ['a', 'b']);
  const original = [pack('old', '2026-01-01T00:00:00.000Z')];
  const copy = sortPacks(original);
  assert.notEqual(copy, original);
  assert.equal(original[0].id, 'old');
});

test('favorite packs sort first while keeping newest-first order inside each group', () => {
  const pack = (id, updatedAt) => ({ id, name: id, updatedAt });
  const packs = [
    pack('newest', '2026-04-01T00:00:00.000Z'),
    pack('fav-old', '2026-01-01T00:00:00.000Z'),
    pack('middle', '2026-03-01T00:00:00.000Z'),
    pack('fav-new', '2026-02-01T00:00:00.000Z')
  ];
  assert.deepEqual(sortPacks(packs, ['fav-old', 'fav-new']).map(item => item.id), ['fav-new', 'fav-old', 'newest', 'middle']);
  assert.deepEqual(sortPacks(packs, new Set(['fav-old'])).map(item => item.id), ['fav-old', 'newest', 'middle', 'fav-new']);
  assert.deepEqual(sortPacks(packs, []).map(item => item.id), ['newest', 'middle', 'fav-new', 'fav-old']);
  assert.deepEqual(sortPacks(packs, ['unknown']).map(item => item.id), ['newest', 'middle', 'fav-new', 'fav-old']);
});

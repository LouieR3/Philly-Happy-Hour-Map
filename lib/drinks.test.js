// Offline tests for finding a happy hour by its drink: node --test lib/drinks.test.js
// Every menu line below is one the live feed really had on 2026-12-26.
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../public/js/drinks.js');
const { happyHours } = require('../public/js/app/data.js');

const menu = (...rows) => D.lines(rows.map(([raw_item, hh_price, more]) => ({ raw_item, hh_price, ...more })));
const names = (list, q) => D.find(list, q).map(l => l.deal[0]);

test('brands are found even though the feed files them under a style', () => {
  const m = menu(['stateside seltzer', 6, { normalized_item: 'Hard Seltzer', category: 'seltzer' }], ['Guinness Non Alcoholic Beer By The Can', 6]);
  assert.deepEqual(names(m, 'Stateside'), ['Stateside Seltzer']);
  assert.equal(names(m, 'guinness').length, 1);
  assert.deepEqual(names(m, 'Surfside'), []);
});

test('menus with letters set apart still match, and show a readable name', () => {
  const m = menu(['E S P R E SS O M A R T I N I', 19], ['H OT & D I R T Y M A R T I N I', 20], ['C L A S S I C M A R G A R I T A', 8]);
  assert.deepEqual(names(m, 'espresso martini'), ['Espresso martini']);
  assert.deepEqual(D.find(m, 'Martini').map(l => l.deal[1]), [20]);          // the espresso one is its own drink
  assert.equal(names(m, 'Margarita').length, 1);
});

test('short names, plurals and accents', () => {
  const m = menu(['HOUSE MARGS\u200b', 7], ['PINOT NOIR ROSÈ', 8], ['$7 Surfsides &', 7], ["Tito’s Handmade", 13]);
  assert.deepEqual(names(m, 'margaritas'), ['House Margs']);
  assert.equal(names(m, 'rose').length, 1);
  assert.equal(names(m, 'surfside').length, 1);
  assert.equal(names(m, 'titos').length, 1);
});

test('drinks named inside food are not drinks', () => {
  const m = menu(['two peppered quail, red cabbage, champagne-plum gastrique', 17], ['red aperitif, rose vermouth, club soda, rosemary', 15]);
  assert.deepEqual(names(m, 'Champagne'), []);
  assert.deepEqual(names(m, 'Rosé'), []);
});

test('anything else needs every word, and very short searches match nothing', () => {
  const m = menu(['Chef Choice Oysters', 2], ['JAMAICAN JERK SEITAN WINGS', 8]);
  assert.equal(names(m, 'oyster').length, 1);
  assert.equal(names(m, 'jerk wings').length, 1);
  assert.equal(names(m, 'jerk oysters').length, 0);
  assert.equal(names(m, 'o').length, 0);
  assert.equal(names(m, '(').length, 0);
});

test('unreadable lines, paragraphs and repeats are left out', () => {
  assert.equal(menu(['k\ufffd\ufffd >~K Guinness', 9], [`Guinness ${'and more '.repeat(20)}`, 5], ['Guinness', null]).length, 0);
  assert.equal(menu(['Guinness', 6], ['GUINNESS', 6]).length, 1);
});

test('the picker counts bars, not lines, and hides drinks nobody lists', () => {
  const groups = D.menu([menu(['Corona', 5], ['Corona Light', 5]), menu(['Corona', 4]), menu(['Fries', 4])]);
  assert.deepEqual(groups.map(g => [g.group, g.drinks.map(d => [d.label, d.bars])]), [['Beer', [['Corona', 2]]]]);
});

test('the app keeps every menu line for searching, not only the ones it shows', () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ raw_item: `House Drink ${'abcdefghijklmnopqrstuvwxyzabcd'[i]}xx`, normalized_item: 'Drink', hh_price: i + 1 }));
  items.push({ raw_item: 'Guinness', normalized_item: 'Beer', hh_price: 6 });
  const [bar] = happyHours([{ name: 'A', lat: 39.95, lng: -75.17, windows: [{ days: ['mon'], start_min: 1020, end_min: 1140 }], items }]);
  assert.equal(bar.i.length, 8);
  assert.equal(D.find(bar.d, 'Guinness').length, 1);
});

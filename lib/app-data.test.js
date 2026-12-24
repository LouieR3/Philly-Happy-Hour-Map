// Offline tests for the app's data converter: node --test lib/app-data.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('../public/js/app/data.js');

const square = { features: [{ properties: { NAME: 'QUEEN VILLAGE' }, geometry: { type: 'Polygon',
  coordinates: [[[-75.2, 39.9], [-75.1, 39.9], [-75.1, 40.0], [-75.2, 40.0], [-75.2, 39.9]]] } }] };
const hood = d.areaFinder(square);

test('times and weekly hours', () => {
  assert.equal(d.minutes('7:00 PM'), 1140);
  assert.equal(d.minutes('07:00', true), 1140);
  assert.equal(d.minutes('12 AM'), 0);
  assert.equal(d.minutes('soon'), null);
  assert.deepEqual(d.week({ Monday: '5:00 PM - 2:00 AM', Tuesday: 'Closed' }), [[[1], 1020, 1560, false]]);
});

test('happy hours drop repeats and junk item names', () => {
  const win = { days: ['mon', 'tue'], start_min: 1020, end_min: 1140 };
  const [bar] = d.happyHours([{ name: 'A', lat: 39.95, lng: -75.17, windows: [win, win],
    items: [{ normalized_item: 'Lager', hh_price: 4, category: 'beer' }, { normalized_item: 'T H I B I T E S', hh_price: 1 }] }]);
  assert.equal(bar.w.length, 1);
  assert.deepEqual(bar.i.map(i => i[0]), ['Lager']);
});

test('quizzo nights at one venue merge, and missing neighborhoods are filled', () => {
  const row = { BUSINESS: 'B', ADDRESS_STREET: '1 St', TIME: '8:00 PM', Latitude: 39.95, Longitude: -75.15, ADDRESS_CITY: 'Philadelphia' };
  const [v] = d.quizzo([{ ...row, WEEKDAY: 'MONDAY' }, { ...row, WEEKDAY: 'THURSDAY' }], hood);
  assert.equal(v.h, 'Queen Village');
  assert.deepEqual(v.nights.map(n => n.d), [1, 4]);
});

test('suburban bars take their town, and team nicknames resolve', () => {
  const { items, teams } = d.sports([{ Name: 'C', Latitude: '40.2', Longitude: '-75.3', Address: '1 Main St, Lansdale, PA 19446',
    other_nhl_nba_mlb_nfl_teams: ['Bills'] }], [{ team_name: 'Buffalo Bills', league: 'NFL', logo_url: 'https://x/y.png' }], hood);
  assert.equal(items[0].h, 'Lansdale');
  assert.deepEqual(items[0].teams, ['Buffalo Bills']);
  assert.equal(teams['Buffalo Bills'].league, 'NFL');
});

test('one address box is read into street, city, state and ZIP', () => {
  const { addressParts } = require('../public/js/app/data.js');
  const read = s => Object.values(addressParts(s));
  assert.deepEqual(read('1310 Drury St, Philadelphia, PA 19107, USA'), ['1310 Drury St', 'Philadelphia', 'PA', '19107']);
  assert.deepEqual(read('1310 Drury St, Unit 2, Philadelphia'), ['1310 Drury St, Unit 2', 'Philadelphia', 'PA', '']);
  assert.deepEqual(read('600 Washington Ave, Ste 11, Philadelphia, PA 19147'), ['600 Washington Ave, Ste 11', 'Philadelphia', 'PA', '19147']);
  assert.deepEqual(read('5 Main St, Media PA 19063'), ['5 Main St', 'Media', 'PA', '19063']);
  assert.deepEqual(read('5 Main St, Collingswood, NJ'), ['5 Main St', 'Collingswood', 'NJ', '']);
  assert.deepEqual(read('5 Main St, PA 19063'), ['5 Main St', 'Philadelphia', 'PA', '19063']);
  assert.deepEqual(read('5 Main St'), ['5 Main St', 'Philadelphia', 'PA', '']);
  assert.deepEqual(read('5 Main St, Unit 2'), ['5 Main St, Unit 2', 'Philadelphia', 'PA', '']);
});

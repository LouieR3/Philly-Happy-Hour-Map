// The style guide has to match the real colors: node --test lib/style.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

const css = read('public/css/tokens.css');
const colors = block => Object.fromEntries([...block.matchAll(/--([\w-]+):(#[0-9A-F]{6})/gi)].map(m => [m[1], m[2].toUpperCase()]));
const [darkCss, lightCss] = css.split('[data-theme="light"]{');
const dark = colors(darkCss), light = { ...dark, ...colors(lightCss) };

test('the guide page holds the same colors as tokens.css', () => {
  assert.ok(read('design/style-guide.html').includes(css.trim()));
});

test('every color in the written guide is the real one', () => {
  const guide = read('design/STYLE.md').toUpperCase();
  for (const [mode, set] of [['dark', dark], ['light', light]]) for (const [name, hex] of Object.entries(set)) {
    if (!name.startsWith('on-')) assert.ok(guide.includes(hex), `${mode} --${name} ${hex} is not in STYLE.md`);
  }
});

test('text and shapes have enough contrast in both modes', () => {
  const light1 = hex => { const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
  const ratio = (a, b) => { const [x, y] = [light1(a), light1(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  for (const [mode, t] of [['dark', dark], ['light', light]]) {
    for (const back of ['bg', 'surface', 'surface2']) {
      for (const text of ['ink', 'muted', 'primary-text', 'secondary', 'tertiary', 'danger', 'hh', 'qz', 'pl', 'sp']) assert.ok(ratio(t[text], t[back]) >= 4.5, `${mode} ${text} on ${back}`);
      for (const shape of ['primary-mark', 'here']) assert.ok(ratio(t[shape], t[back]) >= 3, `${mode} ${shape} on ${back}`);
    }
    for (const fill of ['primary', 'secondary', 'tertiary']) assert.ok(ratio(t[`on-${fill}`], t[fill]) >= 4.5, `${mode} text on ${fill}`);
    for (const part of ['hh', 'qz', 'pl', 'sp']) assert.ok(ratio(t['on-part'], t[part]) >= 4.5, `${mode} text on ${part}`);
  }
});

test('no two rating colors look alike, nor like the bar or your progress', () => {
  const lab = hex => {                                       // OKLab, where distance is close to how different two colors look
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4));
    const [l, m, s] = [.4122 * r + .5363 * g + .0514 * b, .2119 * r + .6807 * g + .1074 * b, .0883 * r + .2817 * g + .63 * b].map(Math.cbrt);
    return [.2105 * l + .7936 * m - .0041 * s, 1.978 * l - 2.4286 * m + .4506 * s, .0259 * l + .7828 * m - .8087 * s];
  };
  for (const [mode, t] of [['dark', dark], ['light', light]]) {
    const names = ['primary-text', 'secondary', 'hh', 'qz', 'pl', 'sp'];
    names.forEach((a, i) => names.slice(i + 1).forEach(b => {
      const p = lab(t[a]), q = lab(t[b]), far = 100 * Math.hypot(...p.map((v, k) => v - q[k]));
      assert.ok(far >= 10, `${mode} ${a} and ${b} are ${far.toFixed(1)} apart`);
    }));
  }
});

test('every kind of rating has a name, a question, a color and an icon', () => {
  const app = read('public/css/app.css'), social = read('public/js/app/social.js');
  const kinds = [...social.match(/const CAT = \{(.*?)\};/)[1].matchAll(/(\w+):/g)].map(m => m[1]);
  assert.deepEqual(kinds, ['overall', 'hh', 'qz', 'pl', 'sp']);
  for (const k of kinds) {
    assert.match(social.split('const ASK = {')[1].split('};')[0], new RegExp(`\\b${k}: \\[`));
    const rules = app.split('}').filter(r => new RegExp(`\\.cat-${k}\\b[^{]*\\{`).test(r)).join();
    assert.ok(rules.includes('--icon:') && rules.includes('--cat-fill:'), `.cat-${k}`);
  }
});

test('styles, pages and map scripts use color names, not values', () => {
  const found = (file, allowed = /^$/) => read(file).split('\n')
    .filter(line => !allowed.test(line))
    .flatMap(line => line.replace(/url\("data:.*?"\)/g, '').match(/#[0-9a-f]{3,8}\b(?=['"`;,} )!])|rgba?\(\s*\d[^)]*\)/gi) || [])
    .filter(c => /^rgb/i.test(c) || [4, 5, 7, 9].includes(c.length));
  assert.deepEqual(found('public/css/app.css').filter(c => !/^#fff$/i.test(c)), []);          // white behind logos
  for (const file of ['public/css/kit.css', 'public/css/dark-theme.css', 'public/css/map-hub.css', 'public/profile.html', 'public/index.html',
    'public/js/new-quizzo-map.js', 'public/js/pool-bars-map.js', 'public/js/happy-hour-map.js']) assert.deepEqual(found(file), [], file);
  assert.deepEqual(found('public/css/draw.css', /dr-legend-bar/), []);                         // the heat map scale
  assert.deepEqual(found('public/js/sports-bars-map.js', /case '|hasPhillyAffil \?/), []);     // team and league colors
});

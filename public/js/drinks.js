// Finding a happy hour by the actual drink: Guinness, Stateside, an espresso martini.
// The menus are read by a script, so names arrive as "stateside seltzer", "HOUSE MARGS" or "E S P R E SS O M A R T I N I".
// Shared by the app and the full site. Plain browser script; also loads in Node for drinks.test.js.
(function (root) {
  // To add a drink: [label, other ways menus write it, words that mean it is something else].
  const MENU = {
    'Beer': [['Guinness'], ['Yuengling'], ['Miller', ['miller lite', 'high life']], ['Modelo'], ['Corona'], ['Stella', ['stella artois']], ['Kenzinger'],
      ['PBR', ['pabst']], ['Allagash'], ['Peroni'], ['Coors'], ['Bud Light', ['budweiser']], ['Narragansett'], ['Citywide', ['city wide', 'citywide special']],
      ['IPA', ['india pale ale']], ['Pale ale', [], ['india']], ['Lager'], ['Pilsner', ['pils', 'pilsener']], ['Stout'], ['Wheat beer', ['hefeweizen', 'witbier']], ['Cider']],
    'Cans and seltzers': [['Stateside'], ['Surfside'], ['High Noon'], ['White Claw'], ['Twisted Tea'], ['Nutrl'], ['Hard seltzer', ['seltzer']]],
    'Cocktails': [['Espresso martini'], ['Margarita', ['marg']], ['Martini', [], ['espresso']], ['Old fashioned'], ['Aperol spritz'], ['Negroni'], ['Manhattan'],
      ['Mule', ['moscow mule']], ['Paloma'], ['Mojito'], ['Daiquiri'], ['Bloody Mary'], ['Mimosa'], ['Sangria'], ['Ranch water'], ['Michelada'], ['Cosmo', ['cosmopolitan']],
      ['Gimlet'], ['Highball'], ['Whiskey sour'], ['French 75'], ['Long Island'], ['Jello shot', ['jell o shot']]],
    'Wine': [['Prosecco'], ['Rosé', ['rose'], ['vermouth']], ['Champagne'], ['Pinot noir'], ['Pinot grigio'], ['Chardonnay'], ['Sauvignon blanc'], ['Cabernet'], ['Malbec'], ['Riesling']],
    'Spirits': [["Tito's"], ['Jameson'], ['Casamigos'], ['Don Julio'], ['Espolon'], ['Jim Beam'], ["Hendrick's"], ["Maker's Mark"], ['Bulleit'], ['Fireball']],
  };
  // "Champagne-plum gastrique" is dinner, not a glass of champagne.
  const COOKED = /\b(battered|marinated|braised|glazed|gastrique|vinaigrette|butter|sauce|stew|cheese|onions?|cabbage|salmon|chicken|pork|beef|shrimp|mussels|burger|sandwich|tacos?|fries|bread|cake|soup)\b/;
  const LONGEST = 120;                                      // longer lines are whole paragraphs the reader failed to split

  const fold = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’‘`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  // Letters set apart for looks. Most words are then one or two letters long.
  const spaced = folded => { const w = folded.split(' '); return w.length > 4 && w.filter(x => x.length < 3).length / w.length > .7; };
  const squash = s => s.replace(/ /g, '');

  const phrase = p => new RegExp(`\\b${p}(?:e?s)?\\b`);
  const KNOWN = Object.entries(MENU).flatMap(([group, rows]) => rows.map(([label, also = [], not = []]) => {
    const names = [label, ...also].map(fold);
    return { label, group, names, tests: names.map(phrase), not };
  }));
  const isKnown = (k, line) => !k.not.some(w => (line.tight || line.text).includes(w))
    && (line.tight ? k.names.some(n => n.length > 4 && line.tight.includes(squash(n))) : k.tests.some(r => r.test(line.text)) && !COOKED.test(line.text));
  const named = q => { const f = fold(q); return KNOWN.find(k => k.names.some(n => f === n || f === n + 's')); };

  const title = s => s.toLowerCase().replace(/(^|[\s(/&-])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\bIpa\b/g, 'IPA');
  function tidy(raw, line) {
    if (line.tight) return KNOWN.find(k => isKnown(k, line))?.label || title(line.tight);
    let s = String(raw).replace(/\s*\(\s*\d[^)]*%?\s*\)/g, '').replace(/^\W+/, '').split(/\s*\|\s*/)[0].replace(/[\s+:,~&*(\u200b-]+$/, '').trim();
    if (s === s.toUpperCase() || s === s.toLowerCase()) s = title(s);
    return s.length > 42 ? s.slice(0, 40).replace(/\s+\S*$/, '') + '…' : s;
  }

  // The feed's items, as lines that can be searched: { deal: [name, price, category, kind, amount], text, tight }
  function lines(items) {
    const out = [], seen = new Set();
    for (const it of items || []) {
      const raw = String(it.raw_item || it.normalized_item || '').trim(), text = fold(raw);
      if (!/[a-z]{3}/.test(squash(text)) || raw.length > LONGEST || raw.includes('\ufffd') || (it.hh_price == null && it.amount == null)) continue;
      const line = { text, tight: spaced(text) ? squash(text) : '' };
      const key = `${text}|${it.hh_price}|${it.amount}`;
      if (seen.has(key)) continue;
      seen.add(key);
      line.deal = [tidy(raw, line), it.hh_price ?? null, it.category || 'other', it.deal_type || 'fixed_price', it.amount ?? null];
      out.push(line);
    }
    return out;
  }

  // The lines that are this drink. A name from MENU uses its rules; anything else has to have every word typed.
  function find(list, query) {
    const known = named(query);
    if (known) return list.filter(l => isKnown(known, l));
    const words = fold(query).split(' ').filter(Boolean);
    if (squash(words.join('')).length < 3) return [];
    const starts = words.map(w => new RegExp(`\\b${w}`));
    return list.filter(l => (l.tight ? l.tight.includes(words.join('')) : starts.every(r => r.test(l.text))));
  }

  // What can be picked: every known drink at least one of these bars lists, with how many bars list it.
  function menu(lists) {
    return Object.keys(MENU).map(group => ({ group, drinks: KNOWN.filter(k => k.group === group)
      .map(k => ({ label: k.label, names: k.names, bars: lists.filter(list => list.some(l => isKnown(k, l))).length }))
      .filter(d => d.bars).sort((a, b) => b.bars - a.bars || a.label.localeCompare(b.label)) })).filter(g => g.drinks.length);
  }

  const cheapest = found => Math.min(...found.map(l => l.deal[1] ?? Infinity));
  const api = { lines, find, menu, fold, cheapest };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.MappyDrinks = api;
})(this);

"""
drink_normalizer.py  —  the "ML type system" for Happy Hour pass 2.

Given a raw menu drink string ("Sam Adams Summer Lager Bottle  $5"), returns:
    { category, normalized_item, confidence, needs_review }
e.g.  "Sam Adams Lager"  -> category=beer,     normalized_item="Lager"
      "Lime Margarita"   -> category=cocktail, normalized_item="Margarita"
      "House Cabernet"   -> category=wine,     normalized_item="Cabernet Sauvignon"

It reuses the existing labeled corpus in  Sips/Sips ML Test Data/ :
    cocktails.txt  -> canonical cocktail names (the normalized target for cocktails)
    wines.txt      -> wine varietals / styles
    beers.txt      -> known beer brands (used to recognize "this is a beer")
plus a beer-STYLE lexicon (lager/IPA/stout/…) because the user wants beer
normalized to its style, which the brand corpus alone doesn't give.

Runs on the Python standard library (difflib for fuzzy matching) so it works
with no heavy deps. If scikit-learn + fuzzywuzzy are installed, set
USE_SKLEARN=1 to additionally train the TF-IDF + LogisticRegression category
classifier from machineLearning.py as a tie-breaker — optional, not required.

CLI:  python drink_normalizer.py --self-test
"""

import os
import re
import difflib
import unicodedata

CORPUS_DIR = os.path.join(os.path.dirname(__file__), '..', 'Sips', 'Sips ML Test Data')

# Packaging / filler tokens that never affect the drink TYPE.
FILLER = {'can', 'cans', 'draft', 'draught', 'bottle', 'bottles', 'btl', 'pint',
          'glass', 'house', 'on', 'tap', 'oz', 'the', 'a', 'our', 'frozen', 'classic'}

# Ordered longest-first so "double ipa" wins over "ipa", "pale ale" over "ale".
BEER_STYLES = [
    'double ipa', 'hazy ipa', 'new england ipa', 'india pale ale', 'pale ale',
    'milk stout', 'imperial stout', 'oatmeal stout', 'light lager', 'vienna lager',
    'amber lager', 'helles', 'pilsner', 'pils', 'hefeweizen', 'witbier', 'wheat',
    'saison', 'tripel', 'dubbel', 'kolsch', 'gose', 'cream ale', 'brown ale',
    'blonde ale', 'amber ale', 'red ale', 'golden ale', 'sour ale', 'sour',
    'porter', 'stout', 'lager', 'pilsener', 'ipa', 'ale',
]

# Token -> canonical varietal/color (supplements wines.txt for short menu names).
WINE_KEYWORDS = {
    'cabernet': 'Cabernet Sauvignon', 'merlot': 'Merlot', 'malbec': 'Malbec',
    'pinot noir': 'Pinot Noir', 'pinot grigio': 'Pinot Grigio', 'pinot gris': 'Pinot Grigio',
    'chardonnay': 'Chardonnay', 'sauvignon blanc': 'Sauvignon Blanc', 'riesling': 'Riesling',
    'syrah': 'Syrah', 'shiraz': 'Syrah', 'zinfandel': 'Zinfandel', 'sangiovese': 'Sangiovese',
    'prosecco': 'Prosecco', 'champagne': 'Champagne', 'rose': 'Rosé', 'rosé': 'Rosé',
    'sangria': 'Sangria', 'red wine': 'Red', 'white wine': 'White', 'red blend': 'Red',
}

SELTZER_BRANDS = ['white claw', 'truly', 'high noon', 'surfside', 'twisted tea',
                  'nutrl', 'stateside', 'montucky', 'arizona hard']
SPIRITS = ['tequila', 'mezcal', 'vodka', 'gin', 'rum', 'bourbon', 'whiskey',
           'whisky', 'scotch', 'cognac', 'brandy', 'aperol', 'campari']
COCKTAIL_HINTS = ['margarita', 'martini', 'mule', 'spritz', 'negroni', 'manhattan',
                  'daiquiri', 'mojito', 'old fashioned', 'sour', 'collins', 'sazerac',
                  'paloma', 'cosmo', 'sangria', 'punch', 'fizz', 'julep', 'colada',
                  'mai tai', 'gimlet', 'highball', 'sling', 'smash', 'toddy']
FOOD_HINTS = ['wing', 'fries', 'slider', 'taco', 'nacho', 'oyster', 'app ', 'apps',
              'appetizer', 'pizza', 'burger', 'flatbread', 'pretzel', 'dip', 'plate',
              'shrimp', 'calamari', 'mussels', 'meatball', 'bites', 'board']


def _clean(s):
    s = (s or '').lower()
    s = re.sub(r'\$\s*\d+(\.\d+)?', ' ', s)          # drop prices
    s = re.sub(r'\b\d+(\.\d+)?%?\b', ' ', s)         # drop ABV / sizes
    s = re.sub(r'[^a-z0-9\'/&\s-]', ' ', s)          # punctuation
    toks = [t for t in s.split() if t not in FILLER]
    return ' '.join(toks).strip()


def _best_fuzzy(text, candidates, floor=0.78):
    """Return (best_candidate, ratio) using difflib, or (None, 0)."""
    best, best_r = None, 0.0
    for c in candidates:
        r = difflib.SequenceMatcher(None, text, c.lower()).ratio()
        if r > best_r:
            best, best_r = c, r
    return (best, best_r) if best_r >= floor else (None, best_r)


class DrinkNormalizer:
    def __init__(self, corpus_dir=CORPUS_DIR):
        self.cocktails = self._load(corpus_dir, 'cocktails.txt')
        self.wines = self._load(corpus_dir, 'wines.txt')
        self.beers = self._load(corpus_dir, 'beers.txt')
        self._beer_brands_lc = [b.lower() for b in self.beers]
        # Distinctive varietal words (len>=5) to recognize wines whose menu name
        # is just a varietal, e.g. "Orange Viognier", "Pinot Noir Rosè".
        self._wine_terms = sorted({w.lower() for w in self.wines if len(w) >= 5}, key=len, reverse=True)

    @staticmethod
    def _load(d, fname):
        path = os.path.join(d, fname)
        try:
            with open(path, encoding='utf-8') as f:
                return [ln.strip() for ln in f if ln.strip()]
        except FileNotFoundError:
            return []

    # ---- category ----------------------------------------------------------
    def _category(self, t):
        if any(h in t for h in FOOD_HINTS):
            return 'food'
        if any(b in t for b in SELTZER_BRANDS):
            return 'seltzer'
        if 'cider' in t:
            return 'cider'
        if any(k in t for k in WINE_KEYWORDS) or re.search(r'\bwine\b|\bvino\b|\bblend\b|\bros[eé]\b', t) \
                or any(re.search(r'\b' + re.escape(w) + r'\b', t) for w in self._wine_terms):
            return 'wine'
        if any(re.search(r'\b' + re.escape(s) + r'\b', t) for s in BEER_STYLES) \
                or any(brand in t for brand in self._beer_brands_lc):
            return 'beer'
        if any(h in t for h in COCKTAIL_HINTS):
            return 'cocktail'
        if any(sp in t for sp in SPIRITS):
            return 'cocktail'   # spirit-forward menu lines are usually cocktails
        return 'other'

    # ---- normalized item per category -------------------------------------
    def _norm_cocktail(self, t):
        for c in self.cocktails:                       # canonical substring wins
            if c.lower() in t:
                return c, 0.95
        best, r = _best_fuzzy(t, self.cocktails, floor=0.80)
        if best:
            return best, round(r, 2)
        return t.title(), 0.4

    @staticmethod
    def _style_display(style):
        # Title-case but keep "IPA" as an acronym ("hazy ipa" -> "Hazy IPA").
        return re.sub(r'\bIpa\b', 'IPA', style.title())

    def _norm_beer(self, t):
        for style in BEER_STYLES:                      # style keyword
            if re.search(r'\b' + re.escape(style) + r'\b', t):
                return self._style_display(style), 0.9
        if any(brand in t for brand in self._beer_brands_lc):
            return 'Beer', 0.6                         # recognized brand, unknown style
        return 'Beer', 0.4

    def _norm_wine(self, t):
        for kw, canon in WINE_KEYWORDS.items():        # keyword -> canonical
            if kw in t:
                return canon, 0.92
        for w in self._wine_terms:                     # varietal from wines.txt
            if re.search(r'\b' + re.escape(w) + r'\b', t):
                return w.title(), 0.9
        if re.search(r'\bros[eé]\b', t):
            return 'Rosé', 0.7
        if 'red' in t:
            return 'Red', 0.6
        if 'white' in t or 'blend' in t:
            return 'White', 0.6
        return 'Wine', 0.4

    def normalize(self, raw):
        t = _clean(raw)
        if not t:
            return {'category': 'other', 'normalized_item': None, 'confidence': 0.0, 'needs_review': True}
        cat = self._category(t)
        if cat == 'cocktail':
            item, conf = self._norm_cocktail(t)
        elif cat == 'beer':
            item, conf = self._norm_beer(t)
        elif cat == 'wine':
            item, conf = self._norm_wine(t)
        elif cat == 'seltzer':
            item, conf = 'Hard Seltzer', 0.85
        elif cat == 'cider':
            item, conf = 'Cider', 0.85
        elif cat == 'food':
            item, conf = 'Food', 0.7
        else:
            item, conf = t.title(), 0.3
        return {
            'category': cat,
            'normalized_item': item,
            'confidence': round(float(conf), 2),
            'needs_review': conf < 0.6 or cat == 'other',
        }


# ── drink type: the value the map filters on ─────────────────────────────────────────────────
# 2026-12-23: llama3.1:8b mostly repeats the menu name as the type ("Heineken", "House Red", "Spring Mule"),
# so a "Lager" filter found almost nothing. This reads the type from the name. Rules are the table in
# hh_knowledge.md section 4 and Louie's corrections. It never changes the category.

# (pattern, cocktail type). hh_deals.refine() also uses this list to spot a cocktail the model filed as beer.
COCKTAIL_WORDS = (
    (re.compile(r"margarita|\bmargs?\b", re.I), "Margarita"),
    (re.compile(r"martini", re.I), "Martini"),
    (re.compile(r"mojito", re.I), "Mojito"),
    (re.compile(r"spritz", re.I), "Spritz"),
    (re.compile(r"old[\s-]?fashion", re.I), "Old Fashioned"),
    (re.compile(r"negroni", re.I), "Negroni"),
    (re.compile(r"daiquiri", re.I), "Daiquiri"),
    (re.compile(r"paloma", re.I), "Paloma"),
    (re.compile(r"\bmule\b", re.I), "Mule"),
    (re.compile(r"manhattan", re.I), "Manhattan"),
    (re.compile(r"cosmopolitan|\bcosmo\b", re.I), "Cosmopolitan"),
    (re.compile(r"\bg\s*&\s*t\b|gin\s*(?:and|&|n)\s*tonic", re.I), "Gin & Tonic"),
    (re.compile(r"bloody\s+mary", re.I), "Bloody Mary"),
    (re.compile(r"mimosa", re.I), "Mimosa"),
    (re.compile(r"bellini", re.I), "Bellini"),
    (re.compile(r"sidecar", re.I), "Sidecar"),
)
_MORE_COCKTAIL_WORDS = (
    (re.compile(r"caipirinha", re.I), "Caipirinha"),
    (re.compile(r"cuba\s+libre", re.I), "Cuba Libre"),
    (re.compile(r"lemon\s*drop", re.I), "Lemon Drop"),
    (re.compile(r"\bpunch\b", re.I), "Punch"),
    (re.compile(r"michelada", re.I), "Michelada"),
    (re.compile(r"ranch\s+water", re.I), "Ranch Water"),
    (re.compile(r"long\s+island", re.I), "Long Island"),
    (re.compile(r"colada", re.I), "Colada"),
    (re.compile(r"highball|single\s+liquor", re.I), "Highball"),
)
_BEER_TYPES = (                                   # first match wins: style words, then brands
    (r"city\s*wide|(?:&|\band\b|\+)\s*(?:a\s+)?shot\b", "Beer & Shot"),
    (r"dark lager|dunkel|schwarz|negra modelo", "Dark Lager"),
    (r"\bipa\b", "IPA"),
    (r"pale ale", "Pale Ale"),
    (r"\bpils(?:ner|ener)?\b|\bstella\b", "Pilsner"),
    (r"\bwheat\b|hefeweizen|witbier|blue moon|allagash white", "Wheat Beer"),
    (r"\bstout\b|guinness", "Stout"),
    (r"\bporter\b", "Porter"),
    (r"\bsaison\b", "Saison"),
    (r"kolsch", "Kolsch"),
    (r"\bsour\b|\bgose\b", "Sour"),
    (r"\blager\b|\bhelles\b|modelo|pacifico|tecate|heineken|singha|yuengling|\bbud\b|budweiser|\bcoors\b|"
     r"miller|\bpbr\b|pabst|corona|peroni|amstel|michelob|dos equis|sapporo|asahi|kirin|tsingtao|"
     r"narragansett|landshark", "Lager"),
    (r"\bale\b", "Ale"),
)
_GRAPES = (
    (r"pinot (?:grigio|gris)", "Pinot Grigio"), (r"pinot noir", "Pinot Noir"),
    (r"sauv(?:ignon)? blanc", "Sauvignon Blanc"), (r"\bcab(?:ernet)?\b", "Cabernet Sauvignon"),
    (r"merlot", "Merlot"), (r"malbec", "Malbec"), (r"chardonnay", "Chardonnay"), (r"riesling", "Riesling"),
    (r"syrah|shiraz", "Syrah"), (r"zinfandel", "Zinfandel"), (r"sangiovese", "Sangiovese"),
    (r"chianti", "Chianti"), (r"lambrusco", "Lambrusco"), (r"bonarda", "Bonarda"), (r"vinho verde", "Vinho Verde"),
    (r"tempranillo", "Tempranillo"), (r"albarino", "Albarino"), (r"moscato", "Moscato"), (r"rioja", "Rioja"),
    (r"garnacha|grenache", "Grenache"), (r"chenin", "Chenin Blanc"), (r"gruner", "Gruner Veltliner"),
)
_LIQUOR_TYPES = ("vodka", "gin", "rum", "tequila", "mezcal", "whiskey", "whisky", "bourbon", "scotch", "rye",
                 "amaro")
_COCKTAIL_GROUP = re.compile(r"^(?:all|select|house|featured|specialty|craft|classic)?\s*(?:cocktails|mixed drinks)$")

# types the model's own answer may keep when the menu name says nothing
_KNOWN = {
    "beer": {t for _, t in _BEER_TYPES} | {"Beer"},
    "wine": {t for _, t in _GRAPES} | {"Red", "White", "Rose", "Sparkling", "Prosecco", "Champagne",
                                       "Orange Wine", "Sangria", "Wine"},
    "cocktail": {t for _, t in COCKTAIL_WORDS + _MORE_COCKTAIL_WORDS} | {"Signature Cocktail", "Cocktail"},
    "spirit": {t.title() for t in _LIQUOR_TYPES} | {"Well Drink", "Shot"},
}


def _fold(s):
    """Lower case without accents, so "Ros\u00e9" and "K\u00f6lsch" match plain patterns."""
    return "".join(c for c in unicodedata.normalize("NFKD", (s or "").lower()) if not unicodedata.combining(c))


def _first(table, text):
    for pattern, kind in table:
        if re.search(pattern, text):
            return kind
    return None


def drink_type(name, category, current=""):
    """The drink type for a deal. Food and 'other' come back unchanged."""
    if category == "seltzer":
        return "Hard Seltzer"
    if category == "cider":
        return "Cider"
    if category not in _KNOWN:
        return current
    text = _fold(name)
    known = next((k for k in _KNOWN[category] if _fold(k) == _fold(current)), None)
    if category == "beer":
        return _first(_BEER_TYPES, text) or known or "Beer"
    if category == "wine":
        if "sangria" in text:
            return "Sangria"
        kind = _first(_GRAPES + ((r"\brose\b", "Rose"), (r"prosecco", "Prosecco"), (r"champagne", "Champagne"),
                                (r"sparkling|\bcava\b|bubbles", "Sparkling"), (r"orange wine", "Orange Wine")), text)
        if kind:
            return kind
        red, white = re.search(r"\bred\b", text), re.search(r"\bwhite\b", text)
        if red or white:
            return "Wine" if red and white else ("Red" if red else "White")
        return known or "Wine"
    if category == "spirit":
        if re.search(r"\bwell\b", text):
            return "Well Drink"
        if re.search(r"\bshots?\b", text):
            return "Shot"
        return _first([(r"\b" + w + r"\b", w.title()) for w in _LIQUOR_TYPES], text) or known or "Spirit"
    if re.search(r"\bpouch|slushie", text):                    # Louie: these are Signature Cocktail
        return "Signature Cocktail"
    for pattern, kind in COCKTAIL_WORDS + _MORE_COCKTAIL_WORDS:
        if pattern.search(text):
            return kind
    if _COCKTAIL_GROUP.match(text.strip()):
        return "Cocktail"
    return known or "Signature Cocktail"


def _self_test():
    n = DrinkNormalizer()
    samples = [
        'Sam Adams Lager', 'Lime Margarita', 'House Cabernet', 'Casamigos Margarita',
        'Yards Philly Pale Ale Draft', 'Miller Lite Bottle', 'Espresso Martini $14',
        'Glass of Prosecco', 'White Claw Mango', 'Angry Orchard Apple Cider',
        'Tito\'s Vodka Soda', 'Aperol Spritz', 'House Red Wine', '1/2 Price Wings',
        'Yuengling Lager', 'Dogfish Head 60 Min IPA', 'Pinot Grigio',
    ]
    print(f'{"RAW":<32} {"CATEGORY":<10} {"NORMALIZED":<22} CONF  REVIEW')
    print('-' * 80)
    for s in samples:
        r = n.normalize(s)
        print(f'{s:<32} {r["category"]:<10} {str(r["normalized_item"]):<22} '
              f'{r["confidence"]:<5} {"!" if r["needs_review"] else ""}')

    _test_drink_type()


def _test_drink_type():
    # (menu name, category, what the model put, expected type). Cases are Louie's corrections and
    # the naming table in hh_knowledge.md section 4.
    cases = [
        ('Modelo Especial Draft', 'beer', 'Modelo Especial Draft', 'Lager'),
        ('Tecate Cans', 'beer', 'Tecate Cans', 'Lager'),
        ('Heineken', 'beer', 'Heineken', 'Lager'),
        ('Negra Modelo', 'beer', 'Negra Modelo', 'Dark Lager'),
        ('Von Trap Dunkel Lager', 'beer', 'Lager', 'Dark Lager'),
        ('Poplar Pils', 'beer', 'Pils', 'Pilsner'),
        ('Bowline IPA', 'beer', 'Bowline', 'IPA'),
        ('Rotating Local Craft Ale', 'beer', '', 'Ale'),
        ('Craft Drafts', 'beer', 'Craft Drafts', 'Beer'),
        ('Select Beers', 'beer', 'Select Beers', 'Beer'),
        ('Oaxaca Citywide', 'beer', 'Oaxaca Citywide', 'Beer & Shot'),
        ('House Red', 'wine', 'House Red', 'Red'),
        ('White Wine', 'wine', 'Wine', 'White'),
        ('House Red or White', 'wine', 'White', 'Wine'),
        ('Harper\u2019s Sangria', 'wine', 'Sangria', 'Sangria'),
        ('White Peach Sangria', 'wine', 'White', 'Sangria'),
        ('Sauvignon Blanc Wine', 'wine', '', 'Sauvignon Blanc'),
        ('Ros\u00e9', 'wine', 'Ros\u00e9', 'Rose'),
        ('House Wine', 'wine', 'House Wine', 'Wine'),
        ('Spring Mule', 'cocktail', 'Spring Mule', 'Mule'),
        ("Grandma's Old Fashion", 'cocktail', "Grandma's Old Fashion", 'Old Fashioned'),
        ("Grandma's Lychee", 'cocktail', "Grandma's Lychee", 'Signature Cocktail'),
        ('Guava Margarita', 'cocktail', 'Guava Margarita', 'Margarita'),
        ('Sparkling Marg', 'cocktail', '', 'Margarita'),
        ('Aperol Spritz', 'cocktail', 'Aperol Spritz', 'Spritz'),
        ('Mixed Drinks or Martinis', 'cocktail', '', 'Martini'),
        ('Blood Orange Margarita Pouch', 'cocktail', '', 'Signature Cocktail'),
        ("Charlie's Punch", 'cocktail', '', 'Punch'),
        ('Cocktails', 'cocktail', 'Cocktails', 'Cocktail'),
        ('The Usual', 'cocktail', 'Margarita', 'Margarita'),
        ('Well Drinks', 'spirit', 'Well Drink', 'Well Drink'),
        ('House Vodka', 'spirit', 'House Vodka', 'Vodka'),
        ('Casco Viejo Shot', 'spirit', '', 'Shot'),
        ('Stateside', 'seltzer', 'Stateside', 'Hard Seltzer'),
        ('Angry Orchard', 'cider', 'Angry Orchard', 'Cider'),
    ]
    bad = [(n, c, cur, want, drink_type(n, c, cur)) for n, c, cur, want in cases if drink_type(n, c, cur) != want]
    assert not bad, bad
    assert drink_type('Carnitas Tacos', 'food', 'Tacos') == 'Tacos', 'food is left alone'
    assert drink_type('Lychee Mocktail', 'other', 'Mocktail') == 'Mocktail', 'other is left alone'
    print(f'PASS drink_type: {len(cases)} menu names map to their drink type; food and other untouched')

if __name__ == '__main__':
    import sys
    if '--self-test' in sys.argv:
        _self_test()
    else:
        print('Use --self-test, or import DrinkNormalizer.')

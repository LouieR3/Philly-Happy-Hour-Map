import json
UV = ['"Money" Light Pilsner | fixed | 4 | beer | Pilsner',
 'Beers | fixed | 5 | beer | Beer',
 'Aperol Spritz | fixed | 6 | cocktail | Spritz',
 'Sangria | fixed | 6 | wine | Sangria',
 'House Wines | fixed | 6 | wine | Red / White',
 'Old Fashioned | fixed | 8 | cocktail | Old Fashioned',
 'Mixed Olives | fixed | 3 | food | Olives',
 'Cheese Fries | fixed | 5 | food | Fries',
 'Truffle Fries | fixed | 5 | food | Fries',
 'Pierogies (2) | fixed | 6 | food | Pierogies',
 'Arancini (2) | fixed | 6 | food | Arancini',
 'Spicy Cauliflower | fixed | 8 | food | Cauliflower',
 'Tomato Pie | fixed | 8 | food | Pizza',
 'Classic Pies | fixed | 10 | food | Pizza']
UVd = dict(has_deals=True, deals=UV, why_missed="deals_present_section_missed",
 section_hint="HAPPY HOUR MONDAY-FRIDAY 3PM-6PM DRINKS \"MONEY\" LIGHT PILSNER ...4",
 unsure=["House Wines is a group item, normalized could be Red / White or Wine","Beers ...5 is a group price for all beers","Classic Pies (rita, bianca or regina) kept as one deal since price is identical"],
 tags=["dot_leader_prices","drinks_and_food_lists","duplicate_bar_listing"],
 note="Full priced list sits right under the HAPPY HOUR heading, dot-leader prices (name ...N), likely missed because prices have no $ sign.")
CM = ['Esquites Fries | fixed | 6 | food | Fries',
 'Brussels Sprouts | fixed | 6 | food | Brussels Sprouts',
 'Edamame | fixed | 6 | food | Edamame',
 'Pork Tacos | fixed | 6 | food | Tacos',
 'Cheesesteak Egg Roll | fixed | 8 | food | Egg Roll',
 'Frozen Astronaut | fixed | 8 | cocktail | Signature Cocktail',
 'Cosmo Spacely | fixed | 8 | cocktail | Signature Cocktail',
 'Tang-A-Rita | fixed | 8 | cocktail | Margarita',
 'Strawberry Nojito (Spirit-Free) | fixed | 6 | other | Mocktail',
 'Red | fixed | 6 | wine | Red',
 'White | fixed | 6 | wine | White',
 'Sparkling | fixed | 6 | wine | Sparkling',
 'Outlaw Mile Hi Light Lager | fixed | 5 | beer | Lager']
def r(id, has, why, note, deals=None, unsure=None, tags=None, hint=""):
    return dict(id=id, has_deals=has, deals=deals or [], why_missed=why, section_hint=hint, unsure=unsure or [], tags=tags or [], note=note)
out = {}
out['spice-28-c659ca']=r('spice-28-c659ca',False,'times_only','Happy Hour 4-7pm and a blurb saying prices are easy on the wallet; no items or prices. Reviews mention spring rolls only.',tags=['times_only','vague_discount'])
out['tequilas-restaurant-0ff444']=r('tequilas-restaurant-0ff444',False,'menu_behind_click_or_image','Home page has Mon-Fri 5-7pm and a HAPPY HOUR nav link; no items in text, deals presumably on the linked page.',unsure=['The happy hour page link is not in the text, so the deals may not be reachable from this URL'],tags=['nav_link_to_hh_page','all_caps_page'])
out['continental-midtown-428a09']=r('continental-midtown-428a09',True,'deals_present_section_missed','The MENUS tab list starts with HAPPY HOUR and the shown tab is the happy hour menu: food $6-8, cocktails $8, wine $6, one beer $5. Window Mon-Fri 5-7pm (Bar Only) is in the HOURS block.',deals=CM,unsure=['BEER $6 heading vs Outlaw Mile Hi Light Lager $5 on its line; used the line price','Cosmo Spacely normalized as Signature Cocktail (invented name)','White could be Sauvignon Blanc per the grape rule','The tab label HAPPY HOUR is the only clue that this list is happy hour'],tags=['tab_menu_first_tab','price_on_next_line','group_heading_price','bar_only'],hint='Available at the Main, Mezzanine, Roof Bar & Lounge')
out['the-dandelion-3a49a4']=r('the-dandelion-3a49a4',False,'menu_behind_click_or_image','Text lists HAPPY HOUR as a menu tab (Mon-Fri 4:30-6:30pm) but the visible list is the first tab (Snacks, Soups, Sandwiches at $8-$29), a regular menu, and the text is cut off. Not happy hour prices.',unsure=['The first tab list looks like the regular menu, so no happy hour deals were taken'],tags=['tab_menu_first_tab','regular_menu_not_hh','truncated_text'])
out['the-tavern-restaurant-70fdf8']=r('the-tavern-restaurant-70fdf8',False,'no_deals_in_text','Only opening hours (Mon-Wed 4pm-11pm, Thu-Sun 4pm-2am). No happy hour mentioned at all.',tags=['opening_hours_as_window'])
out['time-restaurant-e659a0']=r('time-restaurant-e659a0',False,'no_deals_in_text','Only opening and kitchen hours (everyday 5pm-2am). No happy hour mentioned.',tags=['opening_hours_as_window'])
out['triangle-tavern-95685c']=r('triangle-tavern-95685c',False,'times_only','Only "Happy Hour is 4-6 pm Monday through Friday!" No items or prices. Page says check Instagram for specials.',tags=['times_only'])
out['urban-village-brewing-co-0168f9']=dict(id='urban-village-brewing-co-0168f9',section_hint=UVd['section_hint'],**{k:v for k,v in UVd.items() if k!='section_hint'})
out['village-whiskey-baa521']=r('village-whiskey-baa521',False,'times_only','Happy Hour Sunday-Friday 4pm-6pm "Featuring Bar Specials". No items or prices in text; MENUS and SPECIALS are nav links.',tags=['times_only','vague_discount'])
out['vintage-wine-bar-bistro-544ca6']=r('vintage-wine-bar-bistro-544ca6',False,'times_only','Only "Happy Hour Mon-Fri 4pm-6pm". No items or prices.',tags=['times_only'])
out['wm-mulherin-s-sons-1df44a']=r('wm-mulherin-s-sons-1df44a',False,'times_only','Only Happy Hour Monday-Friday 4:00-6:00pm. No items or prices.',tags=['times_only'])
out['zig-zag-bbq-dd241f']=r('zig-zag-bbq-dd241f',False,'no_deals_in_text','Only opening hours; page points to Instagram for daily specials. No happy hour mentioned.',tags=['opening_hours_as_window'])
out['chris-jazz-cafe-d5f65a']=r('chris-jazz-cafe-d5f65a',False,'times_only','Only "Happy Hour: Tues. - Fri., 4:00pm - 6:45pm" in the hours block. No items; there is a Food & Drink nav tab.',tags=['times_only'])
out['hi-lo-taco-co-9153c0']=r('hi-lo-taco-co-9153c0',False,'menu_behind_click_or_image','Windows Tue-Sat 4-6pm and Fri & Sat 9-10pm are in text (banner says every day, block says Tue-Sat). Nav has a HAPPY tab; items are not in this text. Per hh_knowledge the deals live at /menu?...menu=happy-hour.',unsure=['Banner "EVERY DAY" disagrees with info block Tuesday-Saturday'],tags=['banner_vs_block','menu_behind_nav_tab','known_bar_reviewed'])
out['howl-at-the-moon-856647']=r('howl-at-the-moon-856647',False,'menu_behind_click_or_image','Contest page "Win a Happy Hour Party" with a CLICK TO VIEW HAPPY HOUR MENUS button; no items, times or prices in text. Not a real happy hour source page.',tags=['wrong_page_contest','button_to_menu'])
out['bar-bomb-n-440a9e']=r('bar-bomb-n-440a9e',False,'times_only','Day Happy Hour Specials Mon-Wed 5-6pm, Thu-Fri 3-6pm and Night Happy Hour Specials Fri-Sat 9-11pm are headings with times only. No items or prices; a DRINKS MENU link exists.',unsure=['Specials may be on the Drinks Menu page or an image, not visible here'],tags=['times_only','two_windows'])
out['dizengoff-3c5337']=r('dizengoff-3c5337',False,'times_only','Only "Join us for Happy Hour! 2 - 6pm Mon - Fri". No items or prices.',tags=['times_only','repeated_banner_text'])
out['jitters-db7a7e']=r('jitters-db7a7e',False,'no_deals_in_text','Happy Hour says only "Daily specials. You already know." Taco Tuesdays $2 tacos all day is a separate weekday special, not stated as happy hour.',unsure=['Taco Tuesdays $2 tacos is a timed weekday special, policy call, not taken'],tags=['weekday_special_not_hh','out_of_philly'])
out['sonnys-cocktail-joint-458067']=r('sonnys-cocktail-joint-458067',False,'no_deals_in_text','Only opening times by day. No happy hour mentioned.',tags=['opening_hours_as_window'])
out['urban-village-brewing-8a93fd']=dict(UVd, id='urban-village-brewing-8a93fd')
ids=[json.loads(l)['id'] for l in open('teach_in_N3.jsonl',encoding='utf-8')]
assert set(ids)==set(out), set(ids)^set(out)
with open('teach_out_N3.jsonl','w',encoding='utf-8') as f:
    for i in ids:
        o=out[i]; 
        f.write(json.dumps({k:o[k] for k in ['id','has_deals','deals','why_missed','section_hint','unsure','tags','note']},ensure_ascii=False)+'\n')
from collections import Counter
print(Counter(out[i]['why_missed'] for i in ids))

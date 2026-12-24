# Lessons from review

Written by review.py after every save. Read this file, then fold the rules into hh_knowledge.md and the
few-shot examples. Corrections are what Louie fixed; arrows show before -> after.

## Scoreboard (what was right as first written)

| Answer | Bars | Verdict right | Windows right | Deals right | Deals missed | Link right |
|---|---|---|---|---|---|---|
| db | 8 | 8/8 | 2/9 | 0/12 | 20 | 6/8 |
| draft | 9 | 8/9 | 8/8 | 61/61 | 40 | 6/9 |

## Error types (bars affected)

- **missed_deal**: 7  (a deal that was left out)
- **wrong_link**: 5  (pointed at the wrong page)
- **missed_window**: 2  (a window that was left out)
- **extra_not_a_deal**: 2  (listed something that is not a happy-hour deal)
- **wrong_days**: 2  (right window, wrong days)
- **wrong_verdict_false_negative**: 1  (said there is no happy hour; there is)
- **extra_window**: 1  (a window that should not be there)
- **wrong_category**: 1  (beer / wine / cocktail / spirit / food filed wrong)
- **wrong_name**: 1  (the item name was wrong)
- **wrong_normalized**: 1  (wrong drink type (Lager, Pilsner, Margarita, ...))
- **wrong_price**: 1  (wrong price on a fixed-price deal)
- **wrong_time**: 1  (right window, wrong start or end time)

## Corrections by type

### missed_deal

- Bud & Marilyn's (draft): (none) -> Blood Orange Margarita Pouch | fixed | 10 | cocktail | Signature Cocktail
- Bud & Marilyn's (draft): (none) -> Frozen Seasonal Slushie | fixed | 9 | cocktail | Signature Cocktail
- Bud & Marilyn's (draft): (none) -> Stateside | fixed | 7 | seltzer | Hard Seltzer Surfside
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Classic Mojito | fixed | 7 | cocktail | Mojito
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Flavored Mojito | fixed | 7 | cocktail | Mojito
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Classic Caipirinha | fixed | 7 | cocktail | Caipirinha
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Signature Cuba Libre | fixed | 7 | cocktail | Cuba Libre
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Sangria | fixed | 7 | wine | Sangria
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> House Red Wine | fixed | 7 | wine | Red
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> House White Wine | fixed | 7 | wine | White
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Beer | fixed | 7 | beer | Beer
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Single Liquor Cocktail | fixed | 7 | cocktail | Highball
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Guacamole Cubano | fixed | 6.5 | food | Guacamole
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Beef Picadillo Empanada | fixed | 6.5 | food | Empanada
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Chicken de la Casa Empanada | fixed | 6.5 | food | Empanada
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Queso Empanada | fixed | 6.5 | food | Empanada
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Yuca Fries | fixed | 6.5 | food | Fries
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Tostones | fixed | 6.5 | food | Tostones
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Barrio Chino Chicken Wings | fixed | 6.5 | food | Wings
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Dragon Street Meatballs | fixed | 6.5 | food | Meatballs
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Croquetas | fixed | 6.5 | food | Croquetas
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> Churrasco Burger | fixed | 10 | food | Burger
- El Rey (draft): (none) -> Oaxaca Citywide | fixed | 12 | beer | Beer & Shot. Note: Need new category for citywide for this "Tecate with shot of Fidencio mezcal"
- El Rey (draft): (none) -> Jalisco Citywide | fixed | 10 | beer | Beer & Shot. Note: Need new category for citywide for this "Tecate with shot of Libelula Blanco tequila"
- Harper's Garden (draft): (none) -> Old Fashioned | fixed | 7 | cocktail | Old Fashioned
- Harper's Garden (draft): (none) -> Sauvignon Blanc Wine | fixed | 7 | wine | Sauvignon Blanc
- Harper's Garden (draft): (none) -> Cabernet Sauvignon Wine | fixed | 7 | wine | Cabernet Sauvignon
- Harper's Garden (draft): (none) -> Mixed Drinks or Martinis | fixed | 7 | cocktail | Martini. Note: actual full item : "Hidden Still Vodka / $7  Mixed Drinks or Martinis"
- Harper's Garden (draft): (none) -> Mainstay Helles Lager | fixed | 5 | beer | Lager
- Harper's Garden (draft): (none) -> Bowline IPA | fixed | 5 | beer | IPA
- Harper's Garden (draft): (none) -> Harper’s Sangria | fixed | 5 | wine | Sangria. Note: "Harper’s Sangria / $5  Ask your server for selection"
- Hi-lo Taco Co. (db): (none) -> Sparkling Marg | fixed | 6 | cocktail | Margarita
- Hi-lo Taco Co. (db): (none) -> Cucumber Spritz | fixed | 6 | cocktail | Spritz
- Hi-lo Taco Co. (db): (none) -> Poolside Lager | fixed | 5 | beer | Lager
- Hi-lo Taco Co. (db): (none) -> Tecate | fixed | 5 | beer | Lager
- Hi-lo Taco Co. (db): (none) -> Casco Viejo Shot | fixed | 7 | spirit | Shot
- Renata's Kitchen (db): (none) -> Appetizers | off | 1 | food | Appetizer
- Renata's Kitchen (db): (none) -> Draft Beer | off | 2 | beer | Beer
- Renata's Kitchen (db): (none) -> House Wine | fixed | 8 | wine | Wine
- Renata's Kitchen (db): (none) -> City Wide | fixed | 5 | beer | Citywide Special
- Renata's Kitchen (db): (none) -> Bud Lite | fixed | 4 | beer | Lager
- Renata's Kitchen (db): (none) -> PBR | fixed | 4 | beer | Lager
- Renata's Kitchen (db): (none) -> Castaway Rum & Ginger | fixed | 7 | cocktail | Signature Cocktail
- Renata's Kitchen (db): (none) -> Barry's Blackberry Bramble | fixed | 7 | cocktail | Signature Cocktail
- Renata's Kitchen (db): (none) -> Blueberry Crush | fixed | 7 | cocktail | Signature Cocktail
- Renata's Kitchen (db): (none) -> Guava Margarita | fixed | 7 | cocktail | Margarita
- Renata's Kitchen (db): (none) -> Mango Margarita | fixed | 7 | cocktail | Margarita
- Renata's Kitchen (db): (none) -> Hibiscus Margarita | fixed | 7 | cocktail | Margarita
- Renata's Kitchen (db): (none) -> Half price pitchers | pct | 50 | beer | Beer
- Renata's Kitchen (db): (none) -> House Wine | off | 2 | wine | Wine
- Renata's Kitchen (db): (none) -> Draft Beer | off | 1 | beer | Beer
- Veda - Modern Indian Bistro (draft): (none) -> Old Fashioned Gabbar | fixed | 10 | cocktail | Old Fashioned
- Veda - Modern Indian Bistro (draft): (none) -> Maharaja Tonic | fixed | 9 | cocktail | Gin & Tonic
- Veda - Modern Indian Bistro (draft): (none) -> Spicy Margarita | fixed | 9 | cocktail | Margarita
- Veda - Modern Indian Bistro (draft): (none) -> Cosmopolitan | fixed | 9 | cocktail | Cosmopolitan
- Veda - Modern Indian Bistro (draft): (none) -> Lemondrops | fixed | 9 | cocktail | Lemon Drop
- Veda - Modern Indian Bistro (draft): (none) -> House Vodka | fixed | 8 | spirit | Vodka
- Veda - Modern Indian Bistro (draft): (none) -> House Gin | fixed | 8 | spirit | Gin
- Veda - Modern Indian Bistro (draft): (none) -> White Wine | fixed | 7 | wine | White
- Veda - Modern Indian Bistro (draft): (none) -> Red Wine | fixed | 7 | wine | Red

### wrong_link

- Bud & Marilyn's (draft): http://www.budandmarilyns.com -> http://www.budandmarilyns.com/Menus/bar_happyhour22425.pdf
- El Rey (draft): http://www.elreyrestaurant.com -> https://elreyrestaurant.com/#menu-section
- Harper's Garden (draft): https://harpersgardenphilly.com -> https://static1.squarespace.com/static/5ab14184697a9825df928d71/t/6a8dd0a540438e6c066cf037/1787678894592/2026_Harpers_HappyHour.pdf
- Hi-lo Taco Co. (db): https://www.hilotacoco.com -> https://www.hilotacoco.com/menu?location=Hi-Lo+Taco+Co.+&menu=happy-hour
- Renata's Kitchen (db): http://renatas-kitchen.com -> https://www.renatas-kitchen.com/happy-hour

### missed_window

- Cuba Libre Restaurant & Rum Bar (draft): (none) -> mon,tue,wed,thu,fri 16:00-19:30
- Cuba Libre Restaurant & Rum Bar (draft): (none) -> sun 12:00-16:00
- Renata's Kitchen (db): (none) -> tue,wed,thu,fri,sat 20:30-22:30

### extra_not_a_deal

- Renata's Kitchen (db): happy hour menu 2 | fixed | 26 | other | Happy Hour Menu -> (removed)
- Santucci's Original Square Pizza (db): "Game Night Feast" | fixed | 49 | other | Game Night Feast -> (removed)
- Santucci's Original Square Pizza (db): Plus add 25 Traditional or Boneless wings (any flavor) to your order for just | fixed | 25 | food | Food -> (removed)
- Santucci's Original Square Pizza (db): Enjoy a | fixed | 50 | other | Enjoy -> (removed)
- Santucci's Original Square Pizza (db): First Four: March 17 | fixed | 18 | other | First Four March -> (removed)
- Santucci's Original Square Pizza (db): First round: March 19 | fixed | 20 | other | First Round March -> (removed)
- Santucci's Original Square Pizza (db): Second round: March 21 | fixed | 22 | other | Second Round March -> (removed)
- Santucci's Original Square Pizza (db): Sweet 16: March 26 | fixed | 27 | other | Sweet March -> (removed)
- Santucci's Original Square Pizza (db): Elite Eight: March 28 | fixed | 29 | other | Elite Eight March -> (removed)
- Santucci's Original Square Pizza (db): COMING SOON | fixed | 26 | other | Coming Soon -> (removed)
- Santucci's Original Square Pizza (db): COMING SOON | fixed | 15 | other | Coming Soon -> (removed)

### wrong_days

- Hi-lo Taco Co. (db): mon,tue,wed,thu,fri,sat,sun 16:00-18:00 -> tue,wed,thu,fri,sat 16:00-18:00
- Hi-lo Taco Co. (db): fri,sat 21:00-22:00 -> fri,sat,sun 21:00-22:00
- Renata's Kitchen (db): tue,sat 17:00-23:00 -> tue,wed,thu,fri,sat 16:00-18:30

### wrong_verdict_false_negative

- Cuba Libre Restaurant & Rum Bar (draft): said no, truth yes. Note: From main website had to click Philadelphia and then Menu and then Happy Hour. Keep in mind for chain restaurants.

### extra_window

- Hi-lo Taco Co. (db): mon 11:00-14:00 -> (removed)
- Hi-lo Taco Co. (db): tue,wed,thu 11:00-21:00 -> (removed)
- Hi-lo Taco Co. (db): fri,sat 11:00-23:00 -> (removed)
- Hi-lo Taco Co. (db): tue,wed,thu,fri,sat 16:00-18:00 -> (removed)

### wrong_category

- Hi-lo Taco Co. (db): 1/ | fixed | 2 | other | / -> House Marg | fixed | 6 | cocktail | Margarita

### wrong_name

- Hi-lo Taco Co. (db): 1/ | fixed | 2 | other | / -> House Marg | fixed | 6 | cocktail | Margarita

### wrong_normalized

- Hi-lo Taco Co. (db): 1/ | fixed | 2 | other | / -> House Marg | fixed | 6 | cocktail | Margarita

### wrong_price

- Hi-lo Taco Co. (db): 1/ | fixed | 2 | other | / -> House Marg | fixed | 6 | cocktail | Margarita

### wrong_time

- Renata's Kitchen (db): tue,sat 17:00-23:00 -> tue,wed,thu,fri,sat 16:00-18:30

## Rules Louie wrote (what should happen next time)

- Hi-lo Taco Co. (db): Check website main page for link href for happy hour or menu and then on menu page check again for happy hour
- Renata's Kitchen (db): 'Tues - Sat' means Tuesday through Saturday, not just Tuesday and Saturday.

## Bar notes

- Bud & Marilyn's (draft): Actual happy hour deals were on a pdf page linked from the main site that wasn't recorded but seems the deals were found
- Cuba Libre Restaurant & Rum Bar (draft): From main website had to click Philadelphia and then Menu and then Happy Hour. Keep in mind for chain restaurants.
- El Rey (draft): the happy hour link was at #menu-selection and then you had to click the button for happy hour and the link didnt change but the content on the screen did with the happy hour content. It seems you picked it up. You also need to recognize a 'citywide' which is a philly thing of a shot plus a beer. two were missed on the happy hour menu: "Jalisco Citywide" and "Oaxaca Citywide". This needs its new category for citywide
- Harper's Garden (draft): Link for happy hour pdf deals was on Menu page and button called Happy Hour. I dont see Sangria as a drink type
- Hi-lo Taco Co. (db): Again, had to click on menu and then happy hour page from either page navbar or link on main website
- Renata's Kitchen (db): Again, found happy hour as big link on main website page. Happy Hour dates was listed as Tues - Sat 4-6:30 pm which means Tuesday through Saturday, not just Tuesday and Saturday.
- Santucci's Original Square Pizza (db): The deals brought over were just general text and not items of any kind

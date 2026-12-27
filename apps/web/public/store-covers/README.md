# Default store covers

A store without an uploaded cover shows one of these 144 photographs: 16 each for Books, Fashion, Home & Living, Electronics, Beauty, Accessories, Sports, Food & Grocery, and Other. Each is a 960 × 540 (16:9) WebP of at most 90 KB, and pages load them only as they scroll into view.

The set is meant to look colourful and varied: real products and places, no people as subjects, no prominent brands, and no added lettering. Store names and monograms are drawn by the page, never baked into a picture.

`src/components/storeCoverGallery.js` picks a file from the store's category and ID, so a store keeps the same picture on every visit and the 16 pictures are shared evenly. `StoreCover` always prefers an uploaded cover. To change a default, replace the file and keep its name and shape. Changing the number of files per category gives every store a new default. The older SVG illustrations in this folder are not used.

## Sources

All photographs come from Unsplash under the [Unsplash licence](https://unsplash.com/license): free for commercial use, attribution appreciated but not required. They were cropped and resized, and small markings were blurred on `accessories-9`, `accessories-14`, `beauty-1`, `beauty-3`, `books-12`, `books-16`, `electronics-3`, `electronics-7`, `electronics-9`, `electronics-10`, `electronics-13`, `electronics-15`, `food-grocery-5`, `home-living-7`, `other-14`, `sports-1`, `sports-15`.

| File | Creator | Source |
|---|---|---|
| `accessories-1` | MOHAMMADREZA Kr | https://unsplash.com/photos/z4sv0o4jDNM |
| `accessories-2` | Leandro Younis | https://unsplash.com/photos/JIZTVCymk8c |
| `accessories-3` | Jess Bailey | https://unsplash.com/photos/DXd6X3wuRA0 |
| `accessories-4` | Andy Luo | https://unsplash.com/photos/pcKFj-IL_Ew |
| `accessories-5` | Tofan Teodor | https://unsplash.com/photos/l1R9iFWZjac |
| `accessories-6` | Otto Hyytiälä | https://unsplash.com/photos/n8F9eHOjOt0 |
| `accessories-7` | Noah Näf | https://unsplash.com/photos/qhfxY3X6JV0 |
| `accessories-8` | Anthony Calandrelli | https://unsplash.com/photos/s9al8aIiVNU |
| `accessories-9` | Lina Verovaya | https://unsplash.com/photos/TeBKnxH_9XA |
| `accessories-10` | Andreas Fickl | https://unsplash.com/photos/4elcA2EcuFo |
| `accessories-11` | ZEELOOL Glasses | https://unsplash.com/photos/5YVq4kt2J9M |
| `accessories-12` | Tiffany Anthony | https://unsplash.com/photos/09bKHOZ29us |
| `accessories-13` | Arteum.ro | https://unsplash.com/photos/GKbfUFna-9I |
| `accessories-14` | Joel Lee | https://unsplash.com/photos/bRnhoACwDR0 |
| `accessories-15` | Petr Sevcovic | https://unsplash.com/photos/6UMuT5Hrv-o |
| `accessories-16` | Harris Vo | https://unsplash.com/photos/9ER4IFyfohY |
| `beauty-1` | Alexandra Tran | https://unsplash.com/photos/vOJDvdBYYzQ |
| `beauty-2` | Claudia Tocuț | https://unsplash.com/photos/9T9TbzqfTn8 |
| `beauty-3` | William Shu | https://unsplash.com/photos/tlOxSSBgwq8 |
| `beauty-4` | Krissy Ruiz | https://unsplash.com/photos/E1NLt3gDGJ4 |
| `beauty-5` | Steve Huntington | https://unsplash.com/photos/XT1BJhMkHy4 |
| `beauty-6` | Aurélia Dubois | https://unsplash.com/photos/6J0MUsmS4fQ |
| `beauty-7` | Maria Lupan | https://unsplash.com/photos/jzC0pvbXdN8 |
| `beauty-8` | Karen Platt | https://unsplash.com/photos/4Un74sTQjZY |
| `beauty-9` | Muna AbuDhair | https://unsplash.com/photos/OCOrqJHsd-o |
| `beauty-10` | ibnu ihza | https://unsplash.com/photos/g6q3lFAe3kA |
| `beauty-11` | Townsend Walton | https://unsplash.com/photos/Nwzq_MuVZwg |
| `beauty-12` | Marek Studzinski | https://unsplash.com/photos/mzstXkKH8DI |
| `beauty-13` | Denise Chan | https://unsplash.com/photos/SUKlXOejFG8 |
| `beauty-14` | Sokhna Khoudia Saliou MBACKE | https://unsplash.com/photos/nxxjtC1sLvE |
| `beauty-15` | Igor Rand | https://unsplash.com/photos/3J4HyvV9bwY |
| `beauty-16` | Ashley Piszek | https://unsplash.com/photos/9XLxrws19Cw |
| `books-1` | Anna Zakharova | https://unsplash.com/photos/48uh4pmx1CE |
| `books-2` | Karolina Bobek | https://unsplash.com/photos/aJ2Pkoj05_E |
| `books-3` | Alisa Anton | https://unsplash.com/photos/JhxGkGgd3Sw |
| `books-4` | Kelsy Gagnebin | https://unsplash.com/photos/gdeIn8lsTzs |
| `books-5` | Sara | https://unsplash.com/photos/Skcr6X_aLjU |
| `books-6` | Debby Hudson | https://unsplash.com/photos/rKMW1GIo9dE |
| `books-7` | Dan Wayman | https://unsplash.com/photos/5twimJ0bLFE |
| `books-8` | Elena Pechenkina | https://unsplash.com/photos/9q7rsEm_jjI |
| `books-9` | Valdemaras D. | https://unsplash.com/photos/7VPFyhB_j8Y |
| `books-10` | Timothy Barlin | https://unsplash.com/photos/GX4YM64o49U |
| `books-11` | Gabriela | https://unsplash.com/photos/X0GcncTRyqE |
| `books-12` | Zachary Cohen | https://unsplash.com/photos/TZNo2zmrpaA |
| `books-13` | Daniel | https://unsplash.com/photos/wmOlnHoFezI |
| `books-14` | Declan Sun | https://unsplash.com/photos/wzaADxAu9zo |
| `books-15` | Олег Мороз | https://unsplash.com/photos/zLETygkHMvQ |
| `books-16` | Dallas Penner | https://unsplash.com/photos/eeGPD_ESYMA |
| `electronics-1` | Silivan Munguarakarama | https://unsplash.com/photos/NrR9gn3lFKU |
| `electronics-2` | Chris Lynch | https://unsplash.com/photos/20g7ZmZQLH8 |
| `electronics-3` | Milivoj Kuhar | https://unsplash.com/photos/7NJE_JbVReo |
| `electronics-4` | Martin Sanchez | https://unsplash.com/photos/4PDPLw1flgE |
| `electronics-5` | Stéphane Monnet | https://unsplash.com/photos/RJeKDohKu9M |
| `electronics-6` | Bestami Sarıkaya | https://unsplash.com/photos/jtNUtM0wy5I |
| `electronics-7` | Konstantinos Hasandras | https://unsplash.com/photos/aivbDhWuFyw |
| `electronics-8` | Nathan Riley | https://unsplash.com/photos/9q3I8XhesQI |
| `electronics-9` | Sandra Tenschert | https://unsplash.com/photos/-uv6f6mKFbg |
| `electronics-10` | Diego González | https://unsplash.com/photos/-I8lDurtfAo |
| `electronics-11` | Andrey Matveev | https://unsplash.com/photos/J_XCwx5ghoE |
| `electronics-12` | Ali Abdullah | https://unsplash.com/photos/06BZAPrwuEc |
| `electronics-13` | Mohammad Rahman | https://unsplash.com/photos/ZkRG8XYcHkg |
| `electronics-14` | Brian Wangenheim | https://unsplash.com/photos/fck4XWLH5pw |
| `electronics-15` | Joshua Humpfer | https://unsplash.com/photos/Vo0CY_RIcE0 |
| `electronics-16` | Ahmet Kurt | https://unsplash.com/photos/pTAtPNu9Lc8 |
| `fashion-1` | Bennie Bates | https://unsplash.com/photos/IZDEH8Qd7Cg |
| `fashion-2` | Charles Puaud | https://unsplash.com/photos/JGLqm1bnE6E |
| `fashion-3` | Chandler Aitchison | https://unsplash.com/photos/bwv5X7w_J_Y |
| `fashion-4` | Greg Rosenke | https://unsplash.com/photos/7dQOde3ABzs |
| `fashion-5` | Taylor Friehl | https://unsplash.com/photos/v0zxJ0ew0GM |
| `fashion-6` | Bernd 📷 Dittrich | https://unsplash.com/photos/RDVGZn91emQ |
| `fashion-7` | Neil Wallace | https://unsplash.com/photos/eTCogYz7kQE |
| `fashion-8` | Arnel Hasanovic | https://unsplash.com/photos/27VASQtGgU4 |
| `fashion-9` | Nguyen Minh | https://unsplash.com/photos/_aN-PhyPpOc |
| `fashion-10` | Michaela St | https://unsplash.com/photos/EsbeQKsKZNQ |
| `fashion-11` | Eric Prouzet | https://unsplash.com/photos/nZQGm6KGtXk |
| `fashion-12` | Burgess Milner | https://unsplash.com/photos/OYYE4g-I5ZQ |
| `fashion-13` | Nimble Made | https://unsplash.com/photos/kY8hmUQV9Ek |
| `fashion-14` | engin akyurt | https://unsplash.com/photos/VWclpOWJp6c |
| `fashion-15` | Loner Deer | https://unsplash.com/photos/8F5mbO9JxkY |
| `fashion-16` | Zuoranyi | https://unsplash.com/photos/kWXX_3FTJEU |
| `food-grocery-1` | Chantal Garnier | https://unsplash.com/photos/910GanwBoew |
| `food-grocery-2` | Ash Mohnani | https://unsplash.com/photos/NTzyEpNPMsw |
| `food-grocery-3` | Mike Houser | https://unsplash.com/photos/q3H7qKL5a7M |
| `food-grocery-4` | Mink Mingle | https://unsplash.com/photos/qZ5lPCPvdXE |
| `food-grocery-5` | Alexander Schimmeck | https://unsplash.com/photos/JS8E0jTQSsM |
| `food-grocery-6` | Benyamin Bohlouli | https://unsplash.com/photos/Rcj302Npzis |
| `food-grocery-7` | Md Rafiqul Islam | https://unsplash.com/photos/ljMa2dXAKjc |
| `food-grocery-8` | Intrepid | https://unsplash.com/photos/1l2qWh-W5AU |
| `food-grocery-9` | Brooke Lark | https://unsplash.com/photos/atzWFItRHy8 |
| `food-grocery-10` | Sergey Kotenev | https://unsplash.com/photos/UK6tuYeWq-E |
| `food-grocery-11` | Jonah Löffler | https://unsplash.com/photos/evRWOHXJFbE |
| `food-grocery-12` | Steven Ungermann | https://unsplash.com/photos/e6PwBakXOJM |
| `food-grocery-13` | Serghey Savchuk | https://unsplash.com/photos/rkvT2QCetGU |
| `food-grocery-14` | Seval Torun | https://unsplash.com/photos/OH8xbnh6BJE |
| `food-grocery-15` | Luca Volpe | https://unsplash.com/photos/A_lNT5xAhc0 |
| `food-grocery-16` | Clay Banks | https://unsplash.com/photos/XMg7j5umAVo |
| `home-living-1` | Decima Athens | https://unsplash.com/photos/8NyqEmkZ3Fw |
| `home-living-2` | Spacejoy | https://unsplash.com/photos/fCfzthk-1mU |
| `home-living-3` | Lucas de Moura | https://unsplash.com/photos/giknMsljVyM |
| `home-living-4` | Adriano | https://unsplash.com/photos/vXTlQealrzI |
| `home-living-5` | Josh Hild | https://unsplash.com/photos/guQrIxHSouw |
| `home-living-6` | Valeriia Miller | https://unsplash.com/photos/HVdJB6VF6ck |
| `home-living-7` | Decima Athens | https://unsplash.com/photos/BVg__LO2TVY |
| `home-living-8` | Michelle Garres | https://unsplash.com/photos/OrBjpzQ9i2A |
| `home-living-9` | FrontRowSociety_net Andreas Conrad | https://unsplash.com/photos/SqVUSrGysbo |
| `home-living-10` | Sven Brandsma | https://unsplash.com/photos/GWFFvub7Y1U |
| `home-living-11` | Huy Phan | https://unsplash.com/photos/2zITt_Sm9cs |
| `home-living-12` | Peyman Shojaei | https://unsplash.com/photos/cjvs8C0SnoQ |
| `home-living-13` | Francesca Tosolini | https://unsplash.com/photos/qnSTxcs0EEs |
| `home-living-14` | Jessica Ruscello | https://unsplash.com/photos/G8vPQ-XVxxY |
| `home-living-15` | FrontRowSociety_net Andreas Conrad | https://unsplash.com/photos/tQZTqPF1nxs |
| `home-living-16` | Franco Debartolo | https://unsplash.com/photos/kUd6KkVfbCY |
| `other-1` | Eric Prouzet | https://unsplash.com/photos/5lUMTeo7-bE |
| `other-2` | Eric Prouzet | https://unsplash.com/photos/5PkMxH1wh24 |
| `other-3` | Samuel Isaacs | https://unsplash.com/photos/_GDHAgMgs7A |
| `other-4` | Sasun Bughdaryan | https://unsplash.com/photos/hpSf4EWNp7E |
| `other-5` | Margarida Afonso | https://unsplash.com/photos/ahMCpXdUjv0 |
| `other-6` | Alvan Nee | https://unsplash.com/photos/cWG3tiwJL5s |
| `other-7` | Lucas George Wendt | https://unsplash.com/photos/49iJ7bzbCoI |
| `other-8` | Karim MANJRA | https://unsplash.com/photos/cW3nDFVpi10 |
| `other-9` | Zoe Richardson | https://unsplash.com/photos/21XW-kI2GG8 |
| `other-10` | Christopher Machicoane-Hurtaud | https://unsplash.com/photos/tZByNDbHB9c |
| `other-11` | Barn Images | https://unsplash.com/photos/t5YUoHW6zRo |
| `other-12` | VD Photography | https://unsplash.com/photos/pCvyg4e_Kn4 |
| `other-13` | Yana Kovalyova | https://unsplash.com/photos/ZBftjN-kKIM |
| `other-14` | Nicole Almendrada | https://unsplash.com/photos/oIcwk0nS0bs |
| `other-15` | Mehrpouya H | https://unsplash.com/photos/2jAaVdXByZU |
| `other-16` | Claude Laprise | https://unsplash.com/photos/prk1SixNftM |
| `sports-1` | Elizabeth Dunne | https://unsplash.com/photos/LHdJEQp_q0w |
| `sports-2` | Ray Shrewsberry | https://unsplash.com/photos/_78EPmWxz5A |
| `sports-3` | SURYA DEEPAK | https://unsplash.com/photos/KS97Iip-GLg |
| `sports-4` | Jerry Wei | https://unsplash.com/photos/Qpk8kw4nUXs |
| `sports-5` | Christian Stahl | https://unsplash.com/photos/xmGkzY--Fgg |
| `sports-6` | Lisa Keffer | https://unsplash.com/photos/3B8nIiT-Pmc |
| `sports-7` | Jesse Gardner | https://unsplash.com/photos/wTVr4HR4SBI |
| `sports-8` | Chris Taljaard | https://unsplash.com/photos/CqVHbSEYmAM |
| `sports-9` | Hendrik Morkel | https://unsplash.com/photos/BLKZfjRaa6Y |
| `sports-10` | Carlos Felipe Ramírez Mesa | https://unsplash.com/photos/XnNkkw9H9Jc |
| `sports-11` | Nellie Adamyan | https://unsplash.com/photos/s2Jq8xLWBKc |
| `sports-12` | Andrea Stuart | https://unsplash.com/photos/ToYDNFoM8Xo |
| `sports-13` | Valentin Balan | https://unsplash.com/photos/TAT7ZTg7AFQ |
| `sports-14` | The Nigmatic | https://unsplash.com/photos/UZR_gLs6fcw |
| `sports-15` | aboodi vesakaran | https://unsplash.com/photos/n7O4b0aia0o |
| `sports-16` | engin akyurt | https://unsplash.com/photos/ARntD1e8jyw |

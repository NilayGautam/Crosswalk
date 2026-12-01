# Public name lists

These lists test how well a name match finds real partners: `tests/test_lexical.py` runs the lexical stage on them and checks how many names it matches rightly and wrongly.
Each folder holds `far.csv` (`far_id`, `entity`, `far_name`, `far_ident`) and `near.csv` (`near_id`, `subcase`, `near_name`, `entity`, `near_ident`, `note`).
A near name's right partners are the far rows with its `entity`; a near name whose entity has no far row should make no match.
The near names were made from the far names as they are written elsewhere: other spellings, word order, nicknames, initials, accents, legal forms, abbreviations, and one-keystroke typos.

Every list comes from an openly licensed public source:

| Folder         | Source                                                                                                             | License                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| `people`       | Members of Congress (the `congress-legislators` project) and the Federal Election Commission's 2024 candidate file | CC0 1.0; US public domain       |
| `companies`    | Wikidata and the Global Legal Entity Identifier Foundation's LEI records                                           | CC0 1.0                         |
| `drugs`        | RxNorm ingredients from the National Library of Medicine's RxNav, and Medicare Part D drug names from CMS          | US public domain                |
| `cities`       | GeoNames cities over 15,000 people, and Wikidata                                                                   | CC BY 4.0 (GeoNames); CC0 1.0   |
| `counties`     | The Census Bureau's 2020 county codes                                                                              | US public domain                |
| `countries`    | The World Bank's country list, and Wikidata                                                                        | CC BY 4.0 (World Bank); CC0 1.0 |
| `universities` | The National Center for Education Statistics' IPEDS institutions, and Wikidata                                     | US public domain; CC0 1.0       |
| `agencies`     | The Federal Register's agency list and USAspending's agencies                                                      | US public domain                |

The GeoNames data is by GeoNames (geonames.org) and the country list by the World Bank (data.worldbank.org), both under the Creative Commons Attribution 4.0 license, here cut to the names and changed as above.

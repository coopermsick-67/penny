# Geographic data and directory audit

The December 31, 2026 build covers 2,033 distinct Home Depot locations in all 50 states, DC, Guam, Puerto Rico and the US Virgin Islands. Treat this as a directory snapshot. New openings, moves, temporary closures and holiday hours can change results. Use the individual store link or [official locator](https://www.homedepot.com/l/storeDirectory) before travel.

## Store identity and coordinates

- [Matt Stiles, Locations](https://github.com/stiles/locations/blob/9c4252a2f57090a8efee155fb46519aad510c1c4/home-depot/data/processed/home-depot_locations.csv) provides 2,002 stores dated March 3, 2024, with IDs, links, addresses and coordinates. The MIT notice appears below. Treat store numbers as text, padding to four places for comparison.
- [All The Places](https://www.alltheplaces.xyz/) releases [CC0](https://creativecommons.org/publicdomain/zero/1.0/) location data. Its [December 27 snapshot](https://alltheplaces-data.openaddresses.io/runs/2026-12-26-13-32-33/output/home_depot.geojson) includes 2,033 US stores. Its [December 6 snapshot](https://alltheplaces-data.openaddresses.io/runs/2026-12-05-13-32-33/output/home_depot.geojson) supplies regular opening hours keyed by ten-digit telephone number. Those hours describe that week. Confirm exceptions and current hours with the store.
- Exactly 2,001 records matched by unique phone, ZIP and state across the two sources. The December 27 directory omitted the former Manhattan location #6177. The current [Midtown Manhattan location #6140](https://www.homedepot.com/l/Midtown-Manhattan-Relo-6177/NY/New-York/10065/6140) records the relocation. For the 32 unmatched December locations, official Home Depot location links identified the numbers, with state and ZIP checked and the URL retained per store.
- Coordinates use Stiles for matched stores except #6412, #6408, #8437 and #0278, where large mismatches led to selecting the newer record. The other 32 use the December snapshot. Conflicting geocodes can occur in either source, especially for highways, shopping centers and large ZIP areas. Each included location has an address, a unique number, a distinct coordinate pair and a recognized ZIP. No source provides instrument-grade accuracy or guarantees continuous operation.
- For the Milford pilot, all 108 phone and state/ZIP combinations matched the official [Ohio](https://www.homedepot.com/l/OH), [Kentucky](https://www.homedepot.com/l/KY) and [Indiana](https://www.homedepot.com/l/IN) state directories, including all 19 stores within 50 miles. The three directories listed 70, 14 and 24 unique store phone numbers respectively. This checks location membership independently of the pricing model.

## ZIP references

The lookup covers 41,197 distinct five-digit reference keys. The [2026 Census Gazetteer](https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html) supplies representative points for [33,791 ZIP Code Tabulation Areas](https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2026_Gazetteer/2026_Gaz_zcta_national.zip) from the GEOID, INTPTLAT and INTPTLONG fields. Place names, states and 7,406 supplemental geocodes come from [GeoNames](https://www.geonames.org/) [postal code downloads](https://download.geonames.org/export/zip/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The processing combines US, PR, VI, GU, AS and MP, omits military entries without a domestic state, deduplicates by five-digit text key and prefers Census coordinates. GeoNames names may denote mailing cities. Keep the GeoNames attribution link in any redistributed version.

A Census [ZCTA](https://www.census.gov/programs-surveys/geography/guidance/geo-areas/zctas.html) approximates postal delivery geography. Unique, newly assigned, retired, PO box and overseas military ZIP codes can be missing, ambiguous or outdated. This lookup does not establish postal serviceability. Distances are straight-line miles from the reference point, not from the visitor's exact address. In particular, some large Alaskan ZIP areas, including 99503 and 99701, have representative points well away from populated areas. Use a nearby point or a specific store when that happens.

## Independent radius check

An independent Python haversine calculation used a mean Earth radius of 3,958.7613 miles with an inclusive comparison before rounding. The 45150 reference point is 39.166469, −84.230391. The nearest store was Milford #3844 at 2.10 miles and the farthest included store was Washington Courthouse #3843 at 47.95 miles. Springfield #3867 was the first excluded at 58.17 miles. These counts refer only to stores.

| ZIP | Stores within 50 mi | States and territories |
|---|---:|---|
| 45150 | 19 | OH, KY |
| 10001 | 98 | CT, NJ, NY |
| 90210 | 77 | CA |
| 02108 | 49 | MA, NH, RI |
| 98101 | 29 | WA |
| 00901 | 9 | PR |
| 96913 | 1 | GU |
| 00501 | 57 | CT, NY |
| 99501 | 4 | AK |
| 96815 | 4 | HI |
| 33101 | 37 | FL |
| 63101 | 22 | IL, MO |

## License for the Stiles directory

MIT License

Copyright (c) 2024 Matt Stiles

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Lowe's stores

lowes-stores.json holds 1,768 US stores from the [All The Places](https://www.alltheplaces.xyz/) `lowes_us` run of December 26, 2026, released under [CC0](https://creativecommons.org/publicdomain/zero/1.0/). That run has no coordinates, so each store uses the reference point of its ZIP code from zips.json. Distances can be off by a few miles.

// 18 Home Depots and 19 Lowe's. Lowe's numbers carry an L so they never mix. Distances are straight-line miles from the ZIP 45150 point.
const row = (id, name, address, miles, lat, lon) => ({ id, name, address, miles, lat, lon });
export const STORES = [
  row("3844", "Milford", "1094 State Hwy 28, Milford, OH 45150", 3.2, 39.19759, -84.23361),
  row("3812", "Beechmont", "520 Ohio Pike, Cincinnati, OH 45255", 6.6, 39.07308, -84.30459),
  row("3832", "Highland", "3400 Highland Ave, Cincinnati, OH 45213", 7.9, 39.17208, -84.42293),
  row("3813", "Fields-Ertel", "5203 Bardes Rd, Mason, OH 45040", 9.2, 39.29484, -84.32049),
  row("2323", "Cold Spring", "415 Crossroads Blvd, Cold Spring, KY 41076", 13.4, 39.00644, -84.41701),
  row("3823", "West Chester", "7749 Dudley Dr, West Chester, OH 45069", 14.0, 39.35556, -84.37017),
  row("3821", "Forest Park", "1266 Omniplex Dr, Cincinnati, OH 45240", 16.4, 39.30316, -84.5273),
  row("3868", "Lebanon", "1889 Deerfield Rd, Lebanon, OH 45036", 16.9, 39.4054, -84.21169),
  row("3814", "Cross County", "3461 Joseph Rd, Cincinnati, OH 45251", 17.5, 39.23047, -84.59324),
  row("2324", "Crescent Springs", "500 Clock Tower Way, Crescent Springs, KY 41017", 17.6, 39.05343, -84.57093),
  row("3822", "Western Hills", "6300 Glenway Ave, Cincinnati, OH 45211", 18.7, 39.14678, -84.62386),
  row("3861", "E Hamilton", "6562 Winford Ave, Hamilton, OH 45011", 19.9, 39.39202, -84.50698),
  row("2306", "Florence", "99 Spiral Blvd, Florence, KY 41042", 22.4, 39.00936, -84.64118),
  row("3863", "Harrison", "400 Comfort Dr, Harrison, OH 45030", 27.2, 39.26083, -84.79121),
  row("3857", "Miamisburg", "345 N Springboro Pike, Dayton, OH 45449", 32.4, 39.64478, -84.22642),
  row("3854", "Centerville", "5860 Wilmington Pike, Centerville, OH 45459", 34.6, 39.65826, -84.10883),
  row("3855", "Beavercreek", "3775 Presidential Dr, Fairborn, OH 45324", 43.0, 39.77629, -84.06963),
  row("3856", "Trotwood", "5200 Salem Ave, Dayton, OH 45426", 44.5, 39.8192, -84.28211),
  row("L1664", "Lowe's Milford", "5694 Romar Dr, Milford, OH 45150", 2.1, 39.18804, -84.25849),
  row("L1160", "Lowe's Eastgate", "618 Mount Moriah Dr, Cincinnati, OH 45245", 7.6, 39.06565, -84.28819),
  row("L0542", "Lowe's Mason", "9380 S Mason Montgomery Rd, Mason, OH 45040", 10.3, 39.30087, -84.31465),
  row("L1585", "Lowe's Norwood", "5385 Ridge Ave, Cincinnati, OH 45213", 10.5, 39.17032, -84.4256),
  row("L2853", "Lowe's South Lebanon", "575 Corwin Nixon Blvd, South Lebanon, OH 45065", 14.6, 39.37801, -84.22121),
  row("L0760", "Lowe's Springdale", "505 E Kemper Rd, Cincinnati, OH 45246", 14.9, 39.28733, -84.46118),
  row("L2649", "Lowe's West Chester", "7975 Tylersville Square Rd, West Chester, OH 45069", 15.2, 39.35464, -84.37818),
  row("L1071", "Lowe's Highland Heights", "2369 Alexandria Pike, Highland Heights, KY 41076", 15.3, 39.01753, -84.44093),
  row("L0534", "Lowe's Colerain", "10235 Colerain Ave, Cincinnati, OH 45251", 21.0, 39.26129, -84.60346),
  row("L2338", "Lowe's Western Hills", "6150 Harrison Rd, Cincinnati, OH 45247", 22.5, 39.18394, -84.64979),
  row("L0303", "Lowe's Middletown", "3125 Towne Blvd, Middletown, OH 45044", 23.0, 39.48949, -84.33046),
  row("L0554", "Lowe's Florence", "4800 Houston Rd, Florence, KY 41042", 25.5, 38.98721, -84.647),
  row("L0168", "Lowe's Hamilton", "1495 Main St, Hamilton, OH 45013", 26.6, 39.42682, -84.59732),
  row("L0298", "Lowe's Wilmington", "1175 Rombach Ave, Wilmington, OH 45177", 29.8, 39.44799, -83.80872),
  row("L2343", "Lowe's Hillsboro", "107 Careytown Rd, Hillsboro, OH 45133", 32.7, 39.22769, -83.62526),
  row("L0203", "Lowe's Dayton Mall", "2900 Martins Dr, Dayton, OH 45449", 34.4, 39.6638, -84.23826),
  row("L2522", "Lowe's Lawrenceburg", "970 W Eads Pkwy, Lawrenceburg, IN 47025", 35.3, 39.084, -84.88057),
  row("L0089", "Lowe's Beavercreek", "2850 Centre Dr, Fairborn, OH 45324", 43.0, 39.77281, -84.04953),
  row("L0781", "Lowe's Huber Heights", "8421 Old Troy Pike, Huber Heights, OH 45424", 49.4, 39.8777, -84.13688),
];
export const isLowes = (id) => /^L/.test(id ?? "");
/** Where each chain usually ends: 1 cent at Home Depot, 2 cents at Lowe's. */
export const floorOf = (store) => (isLowes(store) ? 2 : 1);
export const isFloor = (store, c) => c > 0 && c <= floorOf(store);
export const STORE = new Map(STORES.map((s) => [s.id, s]));

export function milesBetween(a, b) {
  const A = STORE.get(a), B = STORE.get(b), rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(B.lat - A.lat) / 2) ** 2
    + Math.cos(rad(A.lat)) * Math.cos(rad(B.lat)) * Math.sin(rad(B.lon - A.lon) / 2) ** 2;
  return 3959 * 2 * Math.asin(Math.sqrt(h));
}

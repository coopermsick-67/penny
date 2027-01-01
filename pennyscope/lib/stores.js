// The 18 tracked stores. Distances are straight-line miles from the ZIP 45150 point.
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
];
export const STORE = new Map(STORES.map((s) => [s.id, s]));

export function milesBetween(a, b) {
  const A = STORE.get(a), B = STORE.get(b), rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(B.lat - A.lat) / 2) ** 2
    + Math.cos(rad(A.lat)) * Math.cos(rad(B.lat)) * Math.sin(rad(B.lon - A.lon) / 2) ** 2;
  return 3959 * 2 * Math.asin(Math.sqrt(h));
}

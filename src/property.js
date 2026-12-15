import { HttpError } from './errors.js';
import { fetchJson } from './upstream.js';

/**
 * property_lookup: free US public-domain data, safe to resell.
 * - US Census Geocoder: address normalization, coordinates, county, tract, block.
 * - Census ACS 5-year (needs CENSUS_API_KEY): tract-level home value, rent, income, year built, occupancy.
 * - FEMA National Flood Hazard Layer: flood zone at the point.
 * "This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau."
 * Parcel facts (owner, beds, sale history, valuation) are not included: they need a paid provider.
 */

export const CENSUS_ATTRIBUTION = 'This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.';
export const DEFAULT_ACS_YEAR = '2024';
// Some federal endpoints (FEMA) answer 403 to requests without a User-Agent.
const HEADERS = { 'user-agent': 'ZapToll/1.0 (+https://zaptoll.com)', accept: 'application/json' };

const ACS_VARS = {
  B25077_001E: 'median_home_value_usd',
  B25064_001E: 'median_gross_rent_usd',
  B19013_001E: 'median_household_income_usd',
  B25035_001E: 'median_year_built',
  B01003_001E: 'population',
  B25002_001E: 'housing_units',
  B25002_003E: 'vacant_units',
  B25003_001E: 'occupied_units',
  B25003_002E: 'owner_occupied_units',
};

export function parsePropertyArgs(args = {}) {
  const address = String(args.address ?? args.q ?? '').replace(/\s+/g, ' ').trim();
  if (address.length < 8 || address.length > 200) {
    throw new HttpError(400, 'invalid_address', 'address is required: a full US street address with city and state or ZIP, 8 to 200 characters.');
  }
  if (!/\d/.test(address)) throw new HttpError(400, 'invalid_address', 'address must include a house number, for example 1600 Pennsylvania Ave NW, Washington, DC 20500.');
  return { address };
}

function num(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < -100000) return null; // ACS uses -666666666 style sentinels for missing values.
  return n;
}

function first(list) {
  return Array.isArray(list) && list.length ? list[0] : null;
}

async function acsTract(geo, fetchImpl, config) {
  const key = config.censusApiKey;
  if (!key) return { neighborhood: null, warning: 'Neighborhood statistics are not configured on this server.' };
  const year = config.acsYear || DEFAULT_ACS_YEAR;
  const url = 'https://api.census.gov/data/' + year + '/acs/acs5?get=' + Object.keys(ACS_VARS).join(',')
    + '&for=tract:' + geo.tract + '&in=state:' + geo.state_fips + '%20county:' + geo.county_fips.slice(2)
    + '&key=' + encodeURIComponent(key);
  const rows = await fetchJson(url, fetchImpl, { timeoutMs: 10_000, headers: HEADERS });
  if (!Array.isArray(rows) || rows.length < 2) throw new Error('no ACS row');
  const [header, values] = rows;
  const out = {};
  for (const [code, name] of Object.entries(ACS_VARS)) out[name] = num(values[header.indexOf(code)]);
  const owner = out.occupied_units ? Math.round((out.owner_occupied_units / out.occupied_units) * 1000) / 10 : null;
  const vacancy = out.housing_units ? Math.round((out.vacant_units / out.housing_units) * 1000) / 10 : null;
  return {
    neighborhood: {
      scope: 'census_tract',
      source: 'US Census Bureau ACS ' + year + ' 5-year estimates',
      median_home_value_usd: out.median_home_value_usd,
      median_gross_rent_usd: out.median_gross_rent_usd,
      median_household_income_usd: out.median_household_income_usd,
      median_year_built: out.median_year_built,
      population: out.population,
      housing_units: out.housing_units,
      owner_occupied_pct: Number.isFinite(owner) ? owner : null,
      vacancy_pct: Number.isFinite(vacancy) ? vacancy : null,
    },
  };
}

export async function femaFlood(lon, lat, fetchImpl) {
  const url = 'https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query?geometry=' + lon + ',' + lat
    + '&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=FLD_ZONE,ZONE_SUBTY,SFHA_TF,STATIC_BFE,DFIRM_ID&returnGeometry=false&f=json';
  let data;
  try {
    data = await fetchJson(url, fetchImpl, { timeoutMs: 8_000, headers: HEADERS });
    if (data?.error) throw new Error('FEMA error');
  } catch {
    // FEMA's map service is often slow or briefly down; retry once.
    data = await fetchJson(url, fetchImpl, { timeoutMs: 8_000, headers: HEADERS });
    if (data?.error) throw new Error('FEMA error');
  }
  const attrs = first(data?.features)?.attributes;
  if (!attrs) {
    return { zone: null, special_flood_hazard_area: null, note: 'No FEMA flood map panel covers this point.', source: 'FEMA National Flood Hazard Layer' };
  }
  const bfe = num(attrs.STATIC_BFE);
  return {
    zone: attrs.FLD_ZONE || null,
    zone_subtype: attrs.ZONE_SUBTY || null,
    special_flood_hazard_area: attrs.SFHA_TF === 'T',
    base_flood_elevation_ft: bfe != null && bfe > -9000 ? bfe : null,
    firm_id: attrs.DFIRM_ID || null,
    source: 'FEMA National Flood Hazard Layer',
  };
}

export async function propertyLookup(query, fetchImpl, config = {}) {
  const geoUrl = 'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=' + encodeURIComponent(query.address)
    + '&benchmark=Public_AR_Current&vintage=Current_Current&format=json';
  const geoData = await fetchJson(geoUrl, fetchImpl, { timeoutMs: 15_000, headers: HEADERS });
  const match = first(geoData?.result?.addressMatches);
  if (!match) {
    throw new HttpError(404, 'no_match', 'No US address matched. Use a full street address with city and state or ZIP. You were not charged.', { refund: true });
  }
  const g = match.geographies || {};
  const state = first(g.States) || {};
  const county = first(g.Counties) || {};
  const tract = first(g['Census Tracts']) || {};
  const block = first(g['2020 Census Blocks']) || first(Object.entries(g).find(([k]) => /Census Blocks/.test(k))?.[1]) || {};
  const place = first(g['Incorporated Places']) || first(g['Census Designated Places']) || {};
  const cdKey = Object.keys(g).find((k) => /Congressional Districts/.test(k));
  const cd = cdKey ? first(g[cdKey]) || {} : {};
  const lon = Number(match.coordinates?.x);
  const lat = Number(match.coordinates?.y);
  const c = match.addressComponents || {};
  const geography = {
    state: state.STUSAB || c.state || null,
    state_fips: state.STATE || tract.STATE || null,
    county: county.NAME || null,
    county_fips: county.GEOID || null,
    place: place.NAME || null,
    census_tract: tract.GEOID || null,
    tract: tract.TRACT || null,
    census_block: block.GEOID || null,
    congressional_district: cd.BASENAME || cd.CD119 || cd.CD120 || null,
  };
  const warnings = [];
  const tasks = [
    geography.state_fips && geography.county_fips && geography.tract
      ? acsTract({ state_fips: geography.state_fips, county_fips: geography.county_fips, tract: geography.tract }, fetchImpl, config)
      : Promise.resolve({ neighborhood: null, warning: 'No census tract for this address.' }),
    Number.isFinite(lon) && Number.isFinite(lat) ? femaFlood(lon, lat, fetchImpl) : Promise.resolve(null),
  ];
  const [acs, flood] = await Promise.allSettled(tasks);
  let neighborhood = null;
  if (acs.status === 'fulfilled') {
    neighborhood = acs.value.neighborhood;
    if (acs.value.warning) warnings.push(acs.value.warning);
  } else {
    warnings.push('Neighborhood statistics were unavailable for this call.');
  }
  let floodZone = null;
  if (flood.status === 'fulfilled') floodZone = flood.value;
  else {
    console.error('fema flood lookup failed', flood.reason?.message);
    warnings.push('FEMA flood data was unavailable for this call. Retry later for the flood zone.');
  }
  return {
    query: query.address,
    matched_address: match.matchedAddress,
    address: {
      street: (match.matchedAddress || '').split(',')[0].trim() || null,
      city: c.city || null,
      state: c.state || geography.state,
      zip: c.zip || null,
    },
    location: { lat: Number.isFinite(lat) ? Math.round(lat * 1e6) / 1e6 : null, lon: Number.isFinite(lon) ? Math.round(lon * 1e6) / 1e6 : null },
    geography,
    flood: floodZone,
    neighborhood,
    not_included: 'Parcel facts (owner, beds, baths, square feet, sale history, valuation) are not part of this tool.',
    attribution: CENSUS_ATTRIBUTION,
    sources: ['US Census Geocoder', 'US Census ACS 5-year', 'FEMA National Flood Hazard Layer'],
    warnings,
    as_of: new Date().toISOString(),
  };
}

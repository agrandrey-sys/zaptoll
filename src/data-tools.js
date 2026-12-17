import { HttpError } from './errors.js';
import { fetchJson, UPSTREAM_HOSTS } from './upstream.js';
import { cacheGet, cacheSet } from './cache.js';
import { DATA_TOOLS_2, buildingPermitsTool, zipHousingTrendsTool, insiderTradesTool, earningsCalendarTool } from './data-tools-2.js';
import { CENSUS_ATTRIBUTION, DEFAULT_ACS_YEAR, femaFlood, propertyLookup } from './property.js';
import { stockQuotes } from './quotes.js';
import { parseTokenVerdictArgs, tokenVerdictTool } from './token-verdict.js';
import { parseVerifyArgs, verifyAssetTool } from './verify.js';

/**
 * Data tools added in 1.3.0. Every source is free and public, needs no paid plan,
 * and is called with a descriptive User-Agent:
 *   FEMA National Risk Index, FEMA NFHL flood zones, FEMA OpenFEMA NFIP policies,
 *   CAL FIRE Fire Hazard Severity Zones (2025), US Census Geocoder + ACS,
 *   SEC EDGAR XBRL + full-text search, FRED (St. Louis Fed), ECB rates via Frankfurter,
 *   National Weather Service, Coinbase Exchange public market data.
 */

export const DATA_UA = 'ZapToll/1.5 (+https://zaptoll.com; admin@zaptoll.com)';
const HEADERS = { 'user-agent': DATA_UA, accept: 'application/json' };

function bad(code, message) {
  return new HttpError(400, code, message);
}

function str(value) {
  return value == null ? '' : String(value).replace(/\s+/g, ' ').trim();
}

function round(value, digits = 1) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const f = 10 ** digits;
  return Math.round(Number(value) * f) / f;
}

function first(list) {
  return Array.isArray(list) && list.length ? list[0] : null;
}

export async function fetchText(url, fetchImpl, { headers = {}, timeoutMs = 12000 } = {}) {
  const host = new URL(url).hostname;
  if (!UPSTREAM_HOSTS.has(host)) throw new HttpError(500, 'internal', 'Upstream host is not allowlisted.');
  let response;
  try {
    response = await fetchImpl(url, { headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const message = err?.name === 'TimeoutError' ? 'Upstream timed out.' : 'Upstream request failed: ' + err.message;
    throw new HttpError(502, 'upstream_error', message, { refund: true });
  }
  if (response.status === 429) {
    throw new HttpError(503, 'upstream_rate_limited', 'Upstream ' + host + ' is rate limiting right now. Retry in a few seconds. You were not charged.', { refund: true });
  }
  if (!response.ok) throw new HttpError(502, 'upstream_error', 'Upstream ' + host + ' returned HTTP ' + response.status + '.', { refund: true });
  return response.text();
}

/* ---------------- Location: a US street address, or lat and lon ---------------- */

export function parseLocation(args = {}, { requireAddress = false } = {}) {
  const address = str(args.address ?? args.q);
  if (address) {
    if (address.length < 8 || address.length > 200) throw bad('invalid_address', 'address must be a full US street address with city and state or ZIP, 8 to 200 characters.');
    if (!/\d/.test(address)) throw bad('invalid_address', 'address must include a house number, for example 1600 Pennsylvania Ave NW, Washington, DC 20500.');
    return { address };
  }
  if (requireAddress) throw bad('invalid_address', 'address is required: a full US street address with city and state or ZIP.');
  const latRaw = args.lat ?? args.latitude;
  const lonRaw = args.lon ?? args.lng ?? args.longitude;
  if (latRaw != null && latRaw !== '' && lonRaw != null && lonRaw !== '') {
    const lat = Number(latRaw);
    const lon = Number(lonRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -15 || lat > 72 || lon < -180 || lon > 180) {
      throw bad('invalid_location', 'lat and lon must be decimal degrees, for example lat 38.8977 and lon -77.0365.');
    }
    return { lat: round(lat, 6), lon: round(lon, 6) };
  }
  throw bad('invalid_location', 'Send address (a full US street address) or both lat and lon.');
}

export async function geocodeAddress(address, fetchImpl) {
  const url = 'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=' + encodeURIComponent(address)
    + '&benchmark=Public_AR_Current&vintage=Current_Current&format=json';
  const data = await fetchJson(url, fetchImpl, { timeoutMs: 15_000, headers: HEADERS });
  const match = first(data?.result?.addressMatches);
  if (!match) throw new HttpError(404, 'no_match', 'No US address matched. Use a full street address with city and state or ZIP. You were not charged.', { refund: true });
  const g = match.geographies || {};
  const state = first(g.States) || {};
  const county = first(g.Counties) || {};
  const tract = first(g['Census Tracts']) || {};
  const c = match.addressComponents || {};
  return {
    matched_address: match.matchedAddress || null,
    lat: round(Number(match.coordinates?.y), 6),
    lon: round(Number(match.coordinates?.x), 6),
    state: state.STUSAB || c.state || null,
    state_fips: state.STATE || null,
    county: county.NAME || null,
    county_fips: county.GEOID || null,
    census_tract: tract.GEOID || null,
    zip: c.zip || null,
  };
}

async function locate(loc, fetchImpl) {
  // verify_asset passes an address it has already geocoded so the Census geocoder is called once per request.
  if (loc.resolved) return loc.resolved;
  if (loc.address) return { query: loc.address, ...(await geocodeAddress(loc.address, fetchImpl)) };
  return { query: loc.lat + ',' + loc.lon, matched_address: null, lat: loc.lat, lon: loc.lon, state: null, state_fips: null, county: null, county_fips: null, census_tract: null, zip: null };
}

function placeOut(place) {
  return {
    query: place.query,
    matched_address: place.matched_address,
    location: { lat: place.lat, lon: place.lon },
  };
}

/* ---------------- FEMA National Risk Index (census tract) ---------------- */

const NRI_URL = 'https://services.arcgis.com/XG15cJAlne2vxtgt/arcgis/rest/services/National_Risk_Index_Census_Tracts/FeatureServer/0/query';
export const NRI_HAZARDS = {
  WFIR: 'Wildfire',
  IFLD: 'Inland (riverine) flooding',
  CFLD: 'Coastal flooding',
  HRCN: 'Hurricane',
  TRND: 'Tornado',
  HAIL: 'Hail',
  SWND: 'Strong wind',
  ERQK: 'Earthquake',
  LNDS: 'Landslide',
  WNTW: 'Winter weather',
  ISTM: 'Ice storm',
  CWAV: 'Cold wave',
  HWAV: 'Heat wave',
  DRGT: 'Drought',
  LTNG: 'Lightning',
  TSUN: 'Tsunami',
  VLCN: 'Volcanic activity',
  AVLN: 'Avalanche',
};
const NRI_BASE_FIELDS = ['TRACTFIPS', 'STATEABBRV', 'STATE', 'COUNTY', 'RISK_SCORE', 'RISK_RATNG', 'EAL_RATNG', 'EAL_SPCTL', 'SOVI_RATNG', 'RESL_RATNG', 'NRI_VER'];
export const NRI_SOURCE = 'FEMA National Risk Index (census tract)';

export async function nriAt(lat, lon, fetchImpl, hazards = Object.keys(NRI_HAZARDS)) {
  const fields = [...NRI_BASE_FIELDS, ...hazards.flatMap((h) => [h + '_RISKR', h + '_RISKS'])];
  const url = NRI_URL + '?geometry=' + lon + ',' + lat + '&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields='
    + fields.join(',') + '&returnGeometry=false&f=json';
  const data = await fetchJson(url, fetchImpl, { timeoutMs: 12_000, headers: HEADERS });
  if (data?.error) throw new HttpError(502, 'upstream_error', 'FEMA National Risk Index returned an error.', { refund: true });
  return first(data?.features)?.attributes || null;
}

function hazardRow(attrs, code) {
  const rating = attrs[code + '_RISKR'];
  return { hazard: NRI_HAZARDS[code], code, rating: rating || null, score: round(attrs[code + '_RISKS'], 1) };
}

/* ---------------- CAL FIRE Fire Hazard Severity Zones (2025 maps) ---------------- */

const FHSZ_LAYERS = [
  'https://services1.arcgis.com/jUJYIo9tSA7EHvfZ/arcgis/rest/services/FHSZSRA25_3/FeatureServer/0/query',
  'https://services1.arcgis.com/jUJYIo9tSA7EHvfZ/arcgis/rest/services/FHSALRA25_v1_All/FeatureServer/0/query',
];
export const FHSZ_SOURCE = 'CAL FIRE Fire Hazard Severity Zones (2025 SRA and LRA maps)';

export async function calFireZone(lat, lon, fetchImpl) {
  const hits = await Promise.all(FHSZ_LAYERS.map(async (layer) => {
    const url = layer + '?geometry=' + lon + ',' + lat + '&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=*&returnGeometry=false&f=json';
    const data = await fetchJson(url, fetchImpl, { timeoutMs: 12_000, headers: HEADERS });
    if (data?.error) throw new Error('CAL FIRE error');
    return first(data?.features)?.attributes || null;
  }));
  const attrs = hits.find(Boolean);
  if (!attrs) return { zone: null, responsibility_area: null, in_hazard_zone: false, note: 'Not inside a mapped CAL FIRE Fire Hazard Severity Zone.', source: FHSZ_SOURCE };
  const pick = (suffix) => {
    const key = Object.keys(attrs).find((k) => k === suffix || k.endsWith('_' + suffix));
    return key ? attrs[key] : null;
  };
  const description = pick('FHSZ_Description');
  const code = Number(pick('FHSZ'));
  const inZone = code >= 1 && code <= 3;
  return {
    zone: inZone ? description : null,
    map_label: description || null,
    responsibility_area: pick('SRA') || null,
    in_hazard_zone: inZone,
    note: inZone ? null : 'Mapped by CAL FIRE as outside a Moderate, High or Very High zone (' + (description || 'not zoned') + ').',
    source: FHSZ_SOURCE,
  };
}

/* ---------------- flood_zone ---------------- */

const FLOOD_MEANING = [
  [/^V/, 'Coastal high-hazard area (1% annual chance flood with wave action). Flood insurance is usually required for federally backed mortgages.'],
  [/^A/, 'Special Flood Hazard Area (1% annual chance flood, the "100-year" floodplain). Flood insurance is usually required for federally backed mortgages.'],
  [/^X/, 'Outside the 1% annual chance floodplain. Shaded X is a moderate (0.2%) hazard; unshaded X is minimal. Flood insurance is optional.'],
  [/^D/, 'Possible but undetermined flood hazard (no FEMA analysis).'],
];

export function floodMeaning(zone, subtype) {
  if (!zone) return null;
  const hit = FLOOD_MEANING.find(([re]) => re.test(zone));
  const base = hit ? hit[1] : 'See FEMA flood zone definitions.';
  return subtype && /0\.2/.test(subtype) ? base + ' This point is in the 0.2% annual chance (500-year) area.' : base;
}

export async function floodZoneTool(query, ctx) {
  const place = await locate(query, ctx.fetchImpl);
  const flood = await femaFlood(place.lon, place.lat, ctx.fetchImpl);
  return {
    ...placeOut(place),
    zone: flood.zone,
    zone_subtype: flood.zone_subtype ?? null,
    special_flood_hazard_area: flood.special_flood_hazard_area,
    base_flood_elevation_ft: flood.base_flood_elevation_ft ?? null,
    firm_panel: flood.firm_id ?? null,
    meaning: flood.zone ? floodMeaning(flood.zone, flood.zone_subtype) : (flood.note || null),
    source: 'FEMA National Flood Hazard Layer',
    as_of: new Date().toISOString(),
  };
}

/* ---------------- fire_zone ---------------- */

export async function fireZoneTool(query, ctx) {
  const place = await locate(query, ctx.fetchImpl);
  const warnings = [];
  const [nri, cal] = await Promise.allSettled([
    nriAt(place.lat, place.lon, ctx.fetchImpl, ['WFIR']),
    calFireZone(place.lat, place.lon, ctx.fetchImpl),
  ]);
  const attrs = nri.status === 'fulfilled' ? nri.value : null;
  if (nri.status === 'rejected') warnings.push('FEMA National Risk Index was unavailable for this call.');
  const state = place.state || attrs?.STATEABBRV || null;
  let california = null;
  if (state === 'CA') {
    if (cal.status === 'fulfilled') california = cal.value;
    else warnings.push('CAL FIRE zone map was unavailable for this call.');
  }
  if (!attrs && !california) {
    if (nri.status === 'fulfilled' && !attrs) throw new HttpError(404, 'no_coverage', 'No FEMA National Risk Index census tract covers this point. You were not charged.', { refund: true });
    throw new HttpError(502, 'upstream_error', 'Wildfire sources were unavailable. You were not charged.', { refund: true });
  }
  const wildfire = attrs ? {
    rating: attrs.WFIR_RISKR || null,
    score: round(attrs.WFIR_RISKS, 1),
    census_tract: attrs.TRACTFIPS || null,
    county: attrs.COUNTY || null,
    version: attrs.NRI_VER || null,
    source: NRI_SOURCE,
  } : null;
  const parts = [];
  if (california?.zone) parts.push('CAL FIRE zone: ' + california.zone + ' (' + (california.responsibility_area || 'CA') + ').');
  else if (california) parts.push('Not in a CAL FIRE Moderate, High or Very High zone.');
  if (wildfire?.rating) parts.push('FEMA wildfire risk for the census tract: ' + wildfire.rating + (wildfire.score != null ? ' (score ' + wildfire.score + ' of 100)' : '') + '.');
  return {
    ...placeOut(place),
    state,
    summary: parts.join(' '),
    california_fire_hazard_zone: california,
    wildfire_risk: wildfire,
    notes: [
      'NRI scores are national percentiles for the census tract (0 to 100, higher means riskier than that share of US tracts), not a parcel-level rating.',
      state === 'CA' ? 'CAL FIRE zones are the official California designations used for disclosure and building codes.' : 'CAL FIRE zones cover California only.',
    ],
    sources: [NRI_SOURCE, ...(state === 'CA' ? [FHSZ_SOURCE] : [])],
    warnings,
    as_of: new Date().toISOString(),
  };
}

/* ---------------- property_risk ---------------- */

export async function propertyRiskTool(query, ctx) {
  const place = await locate(query, ctx.fetchImpl);
  const warnings = [];
  const [nri, flood, cal] = await Promise.allSettled([
    nriAt(place.lat, place.lon, ctx.fetchImpl),
    femaFlood(place.lon, place.lat, ctx.fetchImpl),
    calFireZone(place.lat, place.lon, ctx.fetchImpl),
  ]);
  if (nri.status === 'rejected') throw new HttpError(502, 'upstream_error', 'FEMA National Risk Index was unavailable. You were not charged.', { refund: true });
  const attrs = nri.value;
  if (!attrs) throw new HttpError(404, 'no_coverage', 'No FEMA National Risk Index census tract covers this point. You were not charged.', { refund: true });
  const hazards = Object.keys(NRI_HAZARDS).map((code) => hazardRow(attrs, code))
    .filter((h) => h.rating && h.rating !== 'Not Applicable')
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const state = place.state || attrs.STATEABBRV || null;
  let floodZone = null;
  if (flood.status === 'fulfilled') {
    floodZone = { zone: flood.value.zone, zone_subtype: flood.value.zone_subtype ?? null, special_flood_hazard_area: flood.value.special_flood_hazard_area, meaning: flood.value.zone ? floodMeaning(flood.value.zone, flood.value.zone_subtype) : flood.value.note || null };
  } else warnings.push('FEMA flood zone was unavailable for this call.');
  let california = null;
  if (state === 'CA') {
    if (cal.status === 'fulfilled') california = cal.value;
    else warnings.push('CAL FIRE zone map was unavailable for this call.');
  }
  const top = hazards.filter((h) => /High/.test(h.rating)).map((h) => h.hazard);
  return {
    ...placeOut(place),
    state,
    county: attrs.COUNTY || null,
    census_tract: attrs.TRACTFIPS || null,
    overall: {
      risk_rating: attrs.RISK_RATNG || null,
      risk_score: round(attrs.RISK_SCORE, 1),
      expected_annual_loss_rating: attrs.EAL_RATNG || null,
      social_vulnerability_rating: attrs.SOVI_RATNG || null,
      community_resilience_rating: attrs.RESL_RATNG || null,
    },
    top_hazards: top,
    hazards,
    flood_zone: floodZone,
    california_fire_hazard_zone: california,
    notes: ['NRI ratings and scores describe the census tract, not the parcel. Scores are national percentiles from 0 to 100.'],
    sources: [NRI_SOURCE + ', version ' + (attrs.NRI_VER || 'current'), 'FEMA National Flood Hazard Layer', ...(state === 'CA' ? [FHSZ_SOURCE] : [])],
    warnings,
    as_of: new Date().toISOString(),
  };
}

/* ---------------- insurance_estimate ---------------- */

// [FIPS, homeowners HO-3 average premium 2023, renters HO-4 average premium 2023]
// Source: NAIC Dwelling Fire, Homeowners Owner-Occupied, and Homeowners Tenant and Condominium/Cooperative Unit Owner's
// Insurance Report: Data for 2023, as tabulated by the Insurance Information Institute (iii.org). CA data from the
// California Department of Insurance, TX from the Texas Department of Insurance (per the III table notes).
export const STATES = {
  AL: ['01', 1906, 219], AK: ['02', 1216, 193], AZ: ['04', 1194, 166], AR: ['05', 1870, 208], CA: ['06', 1655, 171],
  CO: ['08', 2492, 166], CT: ['09', 2036, 177], DE: ['10', 1196, 146], DC: ['11', 1545, 155], FL: ['12', 2779, 186],
  GA: ['13', 1828, 206], HI: ['15', 1549, 178], ID: ['16', 1135, 152], IL: ['17', 1480, 155], IN: ['18', 1259, 167],
  IA: ['19', 1342, 142], KS: ['20', 1733, 163], KY: ['21', 1525, 160], LA: ['22', 3027, 250], ME: ['23', 1150, 146],
  MD: ['24', 1578, 162], MA: ['25', 2134, 180], MI: ['26', 1110, 178], MN: ['27', 1988, 137], MS: ['28', 2029, 263],
  MO: ['29', 1589, 173], MT: ['30', 1768, 163], NE: ['31', 2142, 146], NV: ['32', 1013, 174], NH: ['33', 1300, 153],
  NJ: ['34', 1551, 151], NM: ['35', 1490, 177], NY: ['36', 1801, 176], NC: ['37', 1852, 174], ND: ['38', 1414, 127],
  OH: ['39', 1116, 163], OK: ['40', 2486, 220], OR: ['41', 1003, 160], PA: ['42', 1217, 153], RI: ['44', 2396, 184],
  SC: ['45', 1753, 187], SD: ['46', 1614, 125], TN: ['47', 1649, 189], TX: ['48', 2864, 201], UT: ['49', 1107, 148],
  VT: ['50', 1215, 155], VA: ['51', 1537, 158], WA: ['53', 1232, 165], WV: ['54', 1179, 172], WI: ['55', 923, 133],
  WY: ['56', 1853, 141], PR: ['72', null, null],
};
export const US_AVERAGE_HO = 1737;
export const US_AVERAGE_RENTERS = 173;
export const INSURANCE_AVG_SOURCE = 'NAIC homeowners (HO-3) and renters (HO-4) average premiums by state, data for 2023, as published by the Insurance Information Institute';
export const NFIP_SOURCE = 'FEMA OpenFEMA NFIP Redacted Policies (actual single-family NFIP policy costs in the ZIP code)';

function ratingBump(rating, veryHigh, high) {
  if (rating === 'Very High') return veryHigh;
  if (rating === 'Relatively High') return high;
  return 1;
}

function roundTo(value, step) {
  return Math.round(value / step) * step;
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
}

export async function nfipZipStats(zip, fetchImpl, now = Date.now()) {
  const since = new Date(now - 730 * 86400_000).toISOString().slice(0, 10);
  // occupancyType 1 and 11 are single-family homes (before and after Risk Rating 2.0).
  const filter = "reportedZipCode eq '" + zip + "' and policyEffectiveDate ge '" + since + "' and (occupancyType eq 1 or occupancyType eq 11)";
  const url = 'https://www.fema.gov/api/open/v3/NfipPolicies?$filter=' + encodeURIComponent(filter)
    + '&$select=policyCost,ratedFloodZone&$top=500';
  const data = await fetchJson(url, fetchImpl, { timeoutMs: 9_000, headers: HEADERS });
  const rows = Array.isArray(data?.NfipPolicies) ? data.NfipPolicies : [];
  const summarize = (list) => {
    const costs = list.map((r) => Number(r.policyCost)).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
    return costs.length ? { policies: costs.length, p25_usd: quantile(costs, 0.25), median_usd: quantile(costs, 0.5), p75_usd: quantile(costs, 0.75) } : null;
  };
  const sfha = rows.filter((r) => /^[AV]/.test(String(r.ratedFloodZone || '')));
  const other = rows.filter((r) => !/^[AV]/.test(String(r.ratedFloodZone || '')));
  return { since, all: summarize(rows), high_risk_zones: summarize(sfha), other_zones: summarize(other), sample_capped: rows.length >= 500 };
}

export async function insuranceEstimateTool(query, ctx) {
  const place = await locate(query, ctx.fetchImpl);
  const warnings = [];
  const [nri, flood, cal, nfip] = await Promise.allSettled([
    nriAt(place.lat, place.lon, ctx.fetchImpl, ['WFIR', 'HRCN', 'TRND', 'HAIL', 'SWND', 'ERQK', 'IFLD', 'CFLD', 'WNTW']),
    femaFlood(place.lon, place.lat, ctx.fetchImpl),
    place.state === 'CA' ? calFireZone(place.lat, place.lon, ctx.fetchImpl) : Promise.resolve(null),
    place.zip ? nfipZipStats(place.zip, ctx.fetchImpl) : Promise.resolve(null),
  ]);
  const state = place.state;
  const avg = STATES[state];
  if (!avg || avg[1] == null) throw new HttpError(404, 'no_state_average', 'No published state average premium for ' + (state || 'this location') + '. You were not charged.', { refund: true });
  const attrs = nri.status === 'fulfilled' ? nri.value : null;
  if (!attrs) warnings.push('FEMA National Risk Index was unavailable, so the estimate is not adjusted for local hazards.');
  const fire = cal.status === 'fulfilled' ? cal.value : null;
  if (cal.status === 'rejected') warnings.push('CAL FIRE zone map was unavailable for this call.');
  const drivers = [];
  let factor = 1;
  if (attrs) {
    const pct = Number(attrs.EAL_SPCTL);
    if (Number.isFinite(pct)) {
      const f = 0.85 + 0.3 * (pct / 100);
      factor *= f;
      drivers.push({ driver: 'Expected annual loss vs the rest of ' + state + ' (state percentile ' + round(pct, 0) + ')', factor: round(f, 2) });
    }
    if (fire?.zone) {
      const f = fire.zone === 'Very High' ? 1.35 : fire.zone === 'High' ? 1.15 : 1.05;
      factor *= f;
      drivers.push({ driver: 'CAL FIRE ' + fire.zone + ' fire hazard zone', factor: f });
    } else if (state !== 'CA') {
      const f = ratingBump(attrs.WFIR_RISKR, 1.25, 1.12);
      if (f > 1) { factor *= f; drivers.push({ driver: 'Wildfire risk ' + attrs.WFIR_RISKR, factor: f }); }
    }
    const h = ratingBump(attrs.HRCN_RISKR, 1.25, 1.12);
    if (h > 1) { factor *= h; drivers.push({ driver: 'Hurricane risk ' + attrs.HRCN_RISKR, factor: h }); }
    const stormRating = [attrs.TRND_RISKR, attrs.HAIL_RISKR, attrs.SWND_RISKR].includes('Very High') ? 'Very High'
      : [attrs.TRND_RISKR, attrs.HAIL_RISKR, attrs.SWND_RISKR].includes('Relatively High') ? 'Relatively High' : null;
    const s = ratingBump(stormRating, 1.15, 1.07);
    if (s > 1) { factor *= s; drivers.push({ driver: 'Tornado, hail or wind risk ' + stormRating, factor: s }); }
  }
  const typical = roundTo(avg[1] * factor, 10);
  const floodInfo = flood.status === 'fulfilled' ? flood.value : null;
  if (!floodInfo) warnings.push('FEMA flood zone was unavailable for this call.');
  let nfipStats = null;
  if (nfip.status === 'fulfilled') nfipStats = nfip.value;
  else warnings.push('NFIP policy data was unavailable for this call.');
  if (!place.zip) warnings.push('No ZIP code, so NFIP flood policy costs were skipped.');
  const sfha = floodInfo?.special_flood_hazard_area === true;
  const zoneGroup = nfipStats ? (sfha ? nfipStats.high_risk_zones : nfipStats.other_zones) || nfipStats.all : null;
  return {
    ...placeOut(place),
    state,
    estimate_not_quote: true,
    disclaimer: 'Estimate only, not a quote or an offer of insurance. Real premiums depend on the home (age, size, roof, construction, rebuild cost), coverage limits, deductibles, claims and credit history, and the insurer. Get quotes from licensed agents or carriers.',
    homeowners: {
      annual_low_usd: roundTo(typical * 0.75, 10),
      annual_typical_usd: typical,
      annual_high_usd: roundTo(typical * 1.35, 10),
      state_average_usd: avg[1],
      us_average_usd: US_AVERAGE_HO,
      risk_factor: round(factor, 2),
      drivers,
      basis: 'State average HO-3 premium (2023) adjusted by FEMA hazard ratings for the census tract using a published ZapToll formula.',
    },
    renters: { annual_low_usd: roundTo(avg[2] * 0.75, 5), annual_typical_usd: avg[2], annual_high_usd: roundTo(avg[2] * 1.35, 5), basis: 'State average HO-4 premium (2023), not adjusted for location.' },
    flood: {
      zone: floodInfo?.zone ?? null,
      special_flood_hazard_area: floodInfo ? floodInfo.special_flood_hazard_area : null,
      likely_required_by_lender: sfha,
      meaning: floodInfo?.zone ? floodMeaning(floodInfo.zone, floodInfo.zone_subtype) : null,
      nfip_policies_in_zip: nfipStats ? {
        zip: place.zip,
        effective_since: nfipStats.since,
        home_type: 'single-family homes',
        matching_zone_group: sfha ? 'A and V zones' : 'other zones',
        ...(zoneGroup || { policies: 0 }),
        all_zones: nfipStats.all,
        sample_capped_at_500: nfipStats.sample_capped,
      } : null,
      note: 'Standard homeowners policies exclude flood. NFIP figures are real annual costs of single-family NFIP policies that took effect in this ZIP code in the last two years, not a quote for this home.',
    },
    earthquake: attrs ? { rating: attrs.ERQK_RISKR || null, note: 'Standard homeowners policies exclude earthquake. A separate policy is needed.' } : null,
    method: 'typical = state average x (0.85 + 0.30 x expected-annual-loss state percentile / 100) x hazard bumps (Very High fire 1.35 / High 1.15 / Moderate 1.05 in CAL FIRE zones, or NRI wildfire Very High 1.25 / Relatively High 1.12 elsewhere; hurricane 1.25 / 1.12; tornado, hail or wind 1.15 / 1.07). Low = 0.75 x typical, high = 1.35 x typical.',
    sources: [INSURANCE_AVG_SOURCE, NRI_SOURCE, 'FEMA National Flood Hazard Layer', NFIP_SOURCE, ...(state === 'CA' ? [FHSZ_SOURCE] : [])],
    warnings,
    as_of: new Date().toISOString(),
  };
}

/* ---------------- area_demographics (Census ACS 5-year) ---------------- */

const ACS_AREA = {
  NAME: 'name',
  B01003_001E: 'population',
  B01002_001E: 'median_age',
  B11001_001E: 'households',
  B19013_001E: 'median_household_income_usd',
  B19301_001E: 'per_capita_income_usd',
  B17001_001E: 'pov_universe',
  B17001_002E: 'pov_below',
  B23025_003E: 'labor_force',
  B23025_005E: 'unemployed',
  B15003_001E: 'edu_universe',
  B15003_022E: 'edu_ba',
  B15003_023E: 'edu_ma',
  B15003_024E: 'edu_prof',
  B15003_025E: 'edu_phd',
  B25077_001E: 'median_home_value_usd',
  B25064_001E: 'median_gross_rent_usd',
  B25035_001E: 'median_year_built',
  B25002_001E: 'housing_units',
  B25002_003E: 'vacant_units',
  B25003_001E: 'occupied_units',
  B25003_002E: 'owner_occupied_units',
};

export function parseAreaArgs(args = {}) {
  const zip = str(args.zip);
  const county = str(args.county_fips);
  const state = str(args.state).toUpperCase();
  const given = [zip, county, state].filter(Boolean).length;
  if (given !== 1) throw bad('invalid_area', 'Send exactly one of zip (5 digits), county_fips (5 digits, state + county), or state (2-letter code).');
  if (zip && !/^\d{5}$/.test(zip)) throw bad('invalid_area', 'zip must be 5 digits, for example 95603.');
  if (county && !/^\d{5}$/.test(county)) throw bad('invalid_area', 'county_fips must be 5 digits (2 state + 3 county), for example 06061 for Placer County, CA.');
  if (state && !STATES[state]) throw bad('invalid_area', 'state must be a 2-letter US state code such as CA or TX.');
  return zip ? { zip } : county ? { county_fips: county } : { state };
}

function acsNum(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > -100000 ? n : null;
}

function pct(part, whole) {
  return part != null && whole ? round((part / whole) * 100, 1) : null;
}

export async function areaDemographicsTool(query, ctx) {
  const key = ctx.config?.censusApiKey;
  if (!key) throw new HttpError(501, 'not_configured', 'Census data is not configured on this server. You were not charged.', { refund: true });
  const year = ctx.config?.acsYear || DEFAULT_ACS_YEAR;
  let geo;
  let scope;
  if (query.zip) { geo = 'for=zip%20code%20tabulation%20area:' + query.zip; scope = 'zip_code_tabulation_area'; }
  else if (query.county_fips) { geo = 'for=county:' + query.county_fips.slice(2) + '&in=state:' + query.county_fips.slice(0, 2); scope = 'county'; }
  else { geo = 'for=state:' + STATES[query.state][0]; scope = 'state'; }
  const url = 'https://api.census.gov/data/' + year + '/acs/acs5?get=' + Object.keys(ACS_AREA).join(',') + '&' + geo + '&key=' + encodeURIComponent(key);
  let rows;
  try {
    rows = await fetchJson(url, ctx.fetchImpl, { timeoutMs: 12_000, headers: HEADERS });
  } catch (err) {
    if (err instanceof HttpError && err.code === 'upstream_error' && /204|400|404/.test(err.message)) {
      throw new HttpError(404, 'no_match', 'The Census Bureau has no ACS data for that area. You were not charged.', { refund: true });
    }
    throw err;
  }
  if (!Array.isArray(rows) || rows.length < 2) throw new HttpError(404, 'no_match', 'The Census Bureau has no ACS data for that area. You were not charged.', { refund: true });
  const [header, values] = rows;
  const v = {};
  for (const [code, name] of Object.entries(ACS_AREA)) v[name] = code === 'NAME' ? values[header.indexOf(code)] : acsNum(values[header.indexOf(code)]);
  const degree = [v.edu_ba, v.edu_ma, v.edu_prof, v.edu_phd].every((n) => n != null) ? v.edu_ba + v.edu_ma + v.edu_prof + v.edu_phd : null;
  return {
    area: { scope, name: v.name, ...query },
    people: {
      population: v.population,
      median_age: v.median_age,
      households: v.households,
      bachelors_or_higher_pct: pct(degree, v.edu_universe),
    },
    income: {
      median_household_income_usd: v.median_household_income_usd,
      per_capita_income_usd: v.per_capita_income_usd,
      poverty_rate_pct: pct(v.pov_below, v.pov_universe),
      unemployment_rate_pct: pct(v.unemployed, v.labor_force),
    },
    housing: {
      median_home_value_usd: v.median_home_value_usd,
      median_gross_rent_usd: v.median_gross_rent_usd,
      median_year_built: v.median_year_built,
      housing_units: v.housing_units,
      owner_occupied_pct: pct(v.owner_occupied_units, v.occupied_units),
      vacancy_pct: pct(v.vacant_units, v.housing_units),
    },
    survey: 'American Community Survey ' + year + ' 5-year estimates',
    attribution: CENSUS_ATTRIBUTION,
    source: 'US Census Bureau ACS 5-year (api.census.gov)',
    as_of: new Date().toISOString(),
  };
}

/* ---------------- economic_indicator (FRED) ---------------- */

export const SERIES = {
  UNRATE: { name: 'Unemployment rate', units: 'percent', frequency: 'monthly', source: 'US Bureau of Labor Statistics', aliases: ['unemployment', 'unemployment_rate'] },
  CPIAUCSL: { name: 'Consumer Price Index, all items (CPI-U)', units: 'index 1982-84=100', frequency: 'monthly', source: 'US Bureau of Labor Statistics', aliases: ['cpi', 'inflation'], yoy: true },
  CPILFESL: { name: 'Core CPI (less food and energy)', units: 'index 1982-84=100', frequency: 'monthly', source: 'US Bureau of Labor Statistics', aliases: ['core_cpi', 'core_inflation'], yoy: true },
  PCEPI: { name: 'PCE price index', units: 'index 2017=100', frequency: 'monthly', source: 'US Bureau of Economic Analysis', aliases: ['pce'], yoy: true },
  PAYEMS: { name: 'Total nonfarm payrolls', units: 'thousands of persons', frequency: 'monthly', source: 'US Bureau of Labor Statistics', aliases: ['payrolls', 'nonfarm_payrolls', 'jobs'] },
  ICSA: { name: 'Initial jobless claims', units: 'claims', frequency: 'weekly', source: 'US Department of Labor', aliases: ['jobless_claims', 'initial_claims'] },
  FEDFUNDS: { name: 'Effective federal funds rate (monthly average)', units: 'percent', frequency: 'monthly', source: 'Board of Governors of the Federal Reserve System', aliases: ['fed_funds', 'fed_funds_rate', 'interest_rate'] },
  DFF: { name: 'Effective federal funds rate (daily)', units: 'percent', frequency: 'daily', source: 'Board of Governors of the Federal Reserve System', aliases: ['fed_funds_daily'] },
  DPRIME: { name: 'Bank prime loan rate', units: 'percent', frequency: 'daily', source: 'Board of Governors of the Federal Reserve System', aliases: ['prime_rate', 'prime'] },
  DGS3MO: { name: '3-month Treasury yield', units: 'percent', frequency: 'daily', source: 'Board of Governors of the Federal Reserve System (H.15)', aliases: ['treasury_3m', '3m'] },
  DGS2: { name: '2-year Treasury yield', units: 'percent', frequency: 'daily', source: 'Board of Governors of the Federal Reserve System (H.15)', aliases: ['treasury_2y', '2y'] },
  DGS10: { name: '10-year Treasury yield', units: 'percent', frequency: 'daily', source: 'Board of Governors of the Federal Reserve System (H.15)', aliases: ['treasury_10y', '10y', 'ten_year'] },
  DGS30: { name: '30-year Treasury yield', units: 'percent', frequency: 'daily', source: 'Board of Governors of the Federal Reserve System (H.15)', aliases: ['treasury_30y', '30y'] },
  T10Y2Y: { name: '10-year minus 2-year Treasury spread', units: 'percentage points', frequency: 'daily', source: 'Federal Reserve Bank of St. Louis (from H.15)', aliases: ['yield_curve', 'spread_10y_2y'] },
  MORTGAGE30US: { name: '30-year fixed mortgage rate (PMMS)', units: 'percent', frequency: 'weekly', source: 'Freddie Mac Primary Mortgage Market Survey', aliases: ['mortgage_30y', 'mortgage_rate', 'mortgage'] },
  MORTGAGE15US: { name: '15-year fixed mortgage rate (PMMS)', units: 'percent', frequency: 'weekly', source: 'Freddie Mac Primary Mortgage Market Survey', aliases: ['mortgage_15y'] },
  GDP: { name: 'Gross domestic product (nominal, SAAR)', units: 'billions of dollars', frequency: 'quarterly', source: 'US Bureau of Economic Analysis', aliases: ['gdp', 'nominal_gdp'] },
  A191RL1Q225SBEA: { name: 'Real GDP growth (annualized, quarter over quarter)', units: 'percent', frequency: 'quarterly', source: 'US Bureau of Economic Analysis', aliases: ['gdp_growth', 'real_gdp_growth'] },
  HOUST: { name: 'Housing starts (SAAR)', units: 'thousands of units', frequency: 'monthly', source: 'US Census Bureau', aliases: ['housing_starts'] },
  RSAFS: { name: 'Retail and food services sales', units: 'millions of dollars', frequency: 'monthly', source: 'US Census Bureau', aliases: ['retail_sales'] },
};

const ALIAS = {};
for (const [id, s] of Object.entries(SERIES)) {
  ALIAS[id.toLowerCase()] = id;
  for (const a of s.aliases) ALIAS[a] = id;
}

export function parseIndicatorArgs(args = {}) {
  const raw = str(args.indicator ?? args.series ?? args.id).toLowerCase().replace(/[\s-]+/g, '_');
  const id = ALIAS[raw];
  if (!id) throw bad('invalid_indicator', 'indicator must be one of: ' + Object.entries(SERIES).map(([k, s]) => s.aliases[0] + ' (' + k + ')').join(', ') + '.');
  let observations = 12;
  if (args.observations != null && args.observations !== '') {
    observations = Number(args.observations);
    if (!Number.isInteger(observations) || observations < 1 || observations > 60) throw bad('invalid_observations', 'observations must be an integer from 1 to 60.');
  }
  return { indicator: id, observations };
}

const YOY_LAG = { monthly: 12, weekly: 52, quarterly: 4, daily: 0 };

export async function economicIndicatorTool(query, ctx) {
  const meta = SERIES[query.indicator];
  const cacheKey = 'fred:' + query.indicator;
  let points = cacheGet(cacheKey);
  if (!points) {
    const years = meta.frequency === 'daily' ? 1 : meta.frequency === 'quarterly' ? 17 : 6;
    const start = new Date(Date.now() - years * 366 * 86400_000).toISOString().slice(0, 10);
    const csv = await fetchText('https://fred.stlouisfed.org/graph/fredgraph.csv?id=' + query.indicator + '&cosd=' + start, ctx.fetchImpl, { headers: { 'user-agent': DATA_UA, accept: 'text/csv' }, timeoutMs: 15_000 });
    points = csv.trim().split(/\r?\n/).slice(1).map((line) => {
      const [date, value] = line.split(',');
      return { date, value: value === '.' || value === '' ? null : Number(value) };
    }).filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number.isFinite(p.value));
    if (!points.length) throw new HttpError(502, 'upstream_error', 'FRED returned no data for ' + query.indicator + '. You were not charged.', { refund: true });
    cacheSet(cacheKey, points, 30 * 60 * 1000);
  }
  const latest = points[points.length - 1];
  const previous = points.length > 1 ? points[points.length - 2] : null;
  const lag = YOY_LAG[meta.frequency];
  const yearAgo = lag && points.length > lag ? points[points.length - 1 - lag] : null;
  return {
    indicator: query.indicator,
    name: meta.name,
    units: meta.units,
    frequency: meta.frequency,
    latest,
    previous,
    change: previous ? round(latest.value - previous.value, 4) : null,
    year_ago: yearAgo,
    yoy_change_pct: meta.yoy && yearAgo ? round(((latest.value - yearAgo.value) / yearAgo.value) * 100, 2) : null,
    observations: points.slice(-query.observations).reverse(),
    source: meta.source,
    attribution: 'Data from FRED, Federal Reserve Bank of St. Louis (fred.stlouisfed.org). Original source: ' + meta.source + '.',
    as_of: new Date().toISOString(),
  };
}

/* ---------------- fx_rate (ECB via Frankfurter) ---------------- */

const ECB = new Set(['AUD', 'BGN', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'HUF', 'IDR', 'ILS', 'INR', 'ISK', 'JPY', 'KRW', 'MXN', 'MYR', 'NOK', 'NZD', 'PHP', 'PLN', 'RON', 'SEK', 'SGD', 'THB', 'TRY', 'USD', 'ZAR']);

export function parseFxArgs(args = {}) {
  const base = (str(args.base) || 'USD').toUpperCase();
  const listRaw = Array.isArray(args.symbols) ? args.symbols.join(',') : str(args.symbols ?? args.to);
  const symbols = (listRaw ? listRaw.toUpperCase().split(/[\s,]+/).filter(Boolean) : ['EUR', 'GBP', 'JPY', 'CAD', 'CNY', 'MXN']).filter((s) => s !== base);
  const all = [base, ...symbols];
  const unknown = all.filter((s) => !ECB.has(s));
  if (unknown.length) throw bad('invalid_currency', 'Unsupported currency: ' + unknown.join(', ') + '. Supported: ' + [...ECB].join(', ') + '.');
  if (!symbols.length || symbols.length > 15) throw bad('invalid_currency', 'symbols must list 1 to 15 currencies other than base.');
  let amount = 1;
  if (args.amount != null && args.amount !== '') {
    amount = Number(args.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e12) throw bad('invalid_amount', 'amount must be a positive number.');
  }
  const date = str(args.date);
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '1999-01-04')) throw bad('invalid_date', 'date must be YYYY-MM-DD on or after 1999-01-04.');
  return { base, symbols: [...new Set(symbols)], amount, date: date || null };
}

export async function fxRateTool(query, ctx) {
  const url = 'https://api.frankfurter.dev/v1/' + (query.date || 'latest') + '?base=' + query.base + '&symbols=' + query.symbols.join(',') + (query.amount !== 1 ? '&amount=' + query.amount : '');
  const data = await fetchJson(url, ctx.fetchImpl, { timeoutMs: 10_000, headers: HEADERS });
  if (!data?.rates) throw new HttpError(502, 'upstream_error', 'No FX rates returned. You were not charged.', { refund: true });
  return {
    base: data.base,
    amount: data.amount,
    rate_date: data.date,
    rates: data.rates,
    note: 'European Central Bank reference rates, published once per working day around 16:00 CET. Not a tradable quote.',
    source: 'European Central Bank via Frankfurter (frankfurter.dev)',
    as_of: new Date().toISOString(),
  };
}

/* ---------------- weather_forecast (National Weather Service) ---------------- */

export function parseWeatherArgs(args = {}) {
  const loc = parseLocation(args);
  let periods = 6;
  if (args.periods != null && args.periods !== '') {
    periods = Number(args.periods);
    if (!Number.isInteger(periods) || periods < 1 || periods > 14) throw bad('invalid_periods', 'periods must be an integer from 1 to 14 (each is a day or a night).');
  }
  return { ...loc, periods };
}

export async function weatherTool(query, ctx) {
  const place = await locate(query, ctx.fetchImpl);
  const nws = { 'user-agent': DATA_UA, accept: 'application/geo+json' };
  let point;
  try {
    point = await fetchJson('https://api.weather.gov/points/' + round(place.lat, 4) + ',' + round(place.lon, 4), ctx.fetchImpl, { timeoutMs: 10_000, headers: nws });
  } catch (err) {
    if (err instanceof HttpError && /HTTP 404/.test(err.message)) throw new HttpError(404, 'no_coverage', 'The National Weather Service covers US locations only. You were not charged.', { refund: true });
    throw err;
  }
  const props = point?.properties || {};
  if (!props.forecast) throw new HttpError(502, 'upstream_error', 'No NWS forecast for this point. You were not charged.', { refund: true });
  const [forecast, alerts] = await Promise.allSettled([
    fetchJson(props.forecast, ctx.fetchImpl, { timeoutMs: 12_000, headers: nws }),
    fetchJson('https://api.weather.gov/alerts/active?point=' + round(place.lat, 4) + ',' + round(place.lon, 4), ctx.fetchImpl, { timeoutMs: 8_000, headers: nws }),
  ]);
  if (forecast.status === 'rejected') throw forecast.reason;
  const periods = (forecast.value?.properties?.periods || []).slice(0, query.periods).map((p) => ({
    name: p.name,
    start: p.startTime,
    temperature: p.temperature,
    temperature_unit: p.temperatureUnit,
    precipitation_chance_pct: p.probabilityOfPrecipitation?.value ?? null,
    wind: [p.windSpeed, p.windDirection].filter(Boolean).join(' '),
    short_forecast: p.shortForecast,
    detailed_forecast: p.detailedForecast,
  }));
  const rel = props.relativeLocation?.properties || {};
  return {
    ...placeOut(place),
    near: [rel.city, rel.state].filter(Boolean).join(', ') || null,
    time_zone: props.timeZone || null,
    periods,
    active_alerts: alerts.status === 'fulfilled' ? (alerts.value?.features || []).slice(0, 10).map((f) => ({
      event: f.properties?.event, severity: f.properties?.severity, headline: f.properties?.headline, effective: f.properties?.effective, expires: f.properties?.expires,
    })) : null,
    source: 'US National Weather Service (api.weather.gov)',
    as_of: new Date().toISOString(),
  };
}

/* ---------------- crypto_quote (Coinbase Exchange public data) ---------------- */

export function parseCryptoArgs(args = {}) {
  const raw = Array.isArray(args.symbols) ? args.symbols.join(',') : str(args.symbols ?? args.assets ?? args.symbol);
  const symbols = [...new Set((raw || 'BTC,ETH,SOL').toUpperCase().split(/[\s,]+/).filter(Boolean).map((s) => s.replace(/-USD$/, '')))];
  if (!symbols.length || symbols.length > 10) throw bad('invalid_symbols', 'symbols must list 1 to 10 crypto symbols, for example BTC,ETH,SOL.');
  const badOne = symbols.find((s) => !/^[A-Z0-9]{2,10}$/.test(s));
  if (badOne) throw bad('invalid_symbols', 'Invalid crypto symbol: ' + badOne + '.');
  return { symbols };
}

async function coinbaseQuote(symbol, fetchImpl) {
  const base = 'https://api.exchange.coinbase.com/products/' + encodeURIComponent(symbol) + '-USD/';
  const [ticker, stats] = await Promise.all([
    fetchJson(base + 'ticker', fetchImpl, { timeoutMs: 8_000, headers: HEADERS }),
    fetchJson(base + 'stats', fetchImpl, { timeoutMs: 8_000, headers: HEADERS }),
  ]);
  const last = Number(ticker.price ?? stats.last);
  const open = Number(stats.open);
  if (!Number.isFinite(last)) throw new Error('no price');
  return {
    symbol,
    pair: symbol + '-USD',
    price_usd: Number(ticker.price ?? stats.last),
    bid_usd: ticker.bid != null ? Number(ticker.bid) : null,
    ask_usd: ticker.ask != null ? Number(ticker.ask) : null,
    change_24h_pct: open > 0 ? round(((last - open) / open) * 100, 2) : null,
    open_24h_usd: Number(stats.open) || null,
    high_24h_usd: Number(stats.high) || null,
    low_24h_usd: Number(stats.low) || null,
    volume_24h: Number(stats.volume) || null,
    volume_30d: Number(stats.volume_30day) || null,
    trade_time: ticker.time || null,
  };
}

export async function cryptoQuoteTool(query, ctx) {
  const quotes = [];
  const warnings = [];
  for (let i = 0; i < query.symbols.length; i += 4) {
    const batch = query.symbols.slice(i, i + 4);
    const results = await Promise.allSettled(batch.map((s) => coinbaseQuote(s, ctx.fetchImpl)));
    results.forEach((r, j) => {
      if (r.status === 'fulfilled') quotes.push(r.value);
      else warnings.push(batch[j] + ': no Coinbase USD market found.');
    });
  }
  if (!quotes.length) throw new HttpError(404, 'no_match', 'No Coinbase USD market for ' + query.symbols.join(', ') + '. You were not charged.', { refund: true });
  return { quotes, warnings, source: 'Coinbase Exchange public market data', as_of: new Date().toISOString() };
}

/* ---------------- sec_search (EDGAR full-text search) ---------------- */

const FORM_RE = /^[A-Z0-9][A-Z0-9\-\/ ]{0,11}$/;

export function parseSecSearchArgs(args = {}) {
  const query = str(args.query ?? args.q);
  if (query.length < 2 || query.length > 200) throw bad('invalid_query', 'query is required, 2 to 200 characters. Use quotes for an exact phrase.');
  const formsRaw = Array.isArray(args.forms) ? args.forms.join(',') : str(args.forms);
  const forms = formsRaw ? formsRaw.toUpperCase().split(/\s*,\s*/).filter(Boolean) : [];
  if (forms.length > 10 || forms.some((f) => !FORM_RE.test(f))) throw bad('invalid_forms', 'forms must be a comma list of SEC form types, for example 10-K,10-Q,8-K.');
  const from = str(args.from ?? args.start_date);
  const to = str(args.to ?? args.end_date);
  for (const d of [from, to]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw bad('invalid_date', 'from and to must be YYYY-MM-DD.');
  const cik = str(args.cik).replace(/\D/g, '');
  if (str(args.cik) && (!cik || cik.length > 10)) throw bad('invalid_cik', 'cik must be up to 10 digits.');
  let count = 10;
  if (args.count != null && args.count !== '') {
    count = Number(args.count);
    if (!Number.isInteger(count) || count < 1 || count > 20) throw bad('invalid_count', 'count must be an integer from 1 to 20.');
  }
  return { query, forms, from: from || null, to: to || null, cik: cik ? cik.padStart(10, '0') : null, count };
}

export async function secSearchTool(query, ctx) {
  const params = new URLSearchParams({ q: query.query });
  if (query.forms.length) params.set('forms', query.forms.join(','));
  if (query.from || query.to) {
    params.set('dateRange', 'custom');
    params.set('startdt', query.from || '2001-01-01');
    params.set('enddt', query.to || new Date().toISOString().slice(0, 10));
  }
  if (query.cik) params.set('ciks', query.cik);
  const data = await fetchJson('https://efts.sec.gov/LATEST/search-index?' + params.toString(), ctx.fetchImpl, {
    timeoutMs: 15_000, headers: { 'user-agent': ctx.config?.secUserAgent || 'ZapToll admin@zaptoll.com', accept: 'application/json' },
  });
  const hits = (data?.hits?.hits || []).slice(0, query.count).map((h) => {
    const s = h._source || {};
    const [adsh, file] = String(h._id || '').split(':');
    const cik = String(first(s.ciks) || '').replace(/^0+/, '');
    const folder = 'https://www.sec.gov/Archives/edgar/data/' + cik + '/' + String(adsh || s.adsh || '').replace(/-/g, '');
    return {
      company: first(s.display_names) || null,
      cik: first(s.ciks) || null,
      form: s.form || s.file_type || null,
      filed: s.file_date || null,
      period_ending: s.period_ending || null,
      description: s.file_description || null,
      document_url: file ? folder + '/' + file : null,
      filing_index_url: adsh ? folder + '/' + adsh + '-index.html' : null,
      business_location: first(s.biz_locations) || null,
    };
  });
  return {
    query: query.query,
    total_matches: data?.hits?.total?.value ?? hits.length,
    hits,
    note: 'Full-text search covers EDGAR filings from 2001. Open a document with web_read or pdf_extract.',
    source: 'SEC EDGAR full-text search (efts.sec.gov)',
    as_of: new Date().toISOString(),
  };
}

/* ---------------- company_financials (SEC XBRL company concepts) ---------------- */

const CONCEPTS = {
  revenue: ['us-gaap', ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet'], 'USD', 'flow'],
  net_income: ['us-gaap', ['NetIncomeLoss'], 'USD', 'flow'],
  operating_income: ['us-gaap', ['OperatingIncomeLoss'], 'USD', 'flow'],
  eps_diluted: ['us-gaap', ['EarningsPerShareDiluted'], 'USD/shares', 'flow'],
  operating_cash_flow: ['us-gaap', ['NetCashProvidedByUsedInOperatingActivities'], 'USD', 'flow'],
  capex: ['us-gaap', ['PaymentsToAcquirePropertyPlantAndEquipment'], 'USD', 'flow'],
  total_assets: ['us-gaap', ['Assets'], 'USD', 'instant'],
  total_liabilities: ['us-gaap', ['Liabilities'], 'USD', 'instant'],
  shareholders_equity: ['us-gaap', ['StockholdersEquity'], 'USD', 'instant'],
  cash: ['us-gaap', ['CashAndCashEquivalentsAtCarryingValue'], 'USD', 'instant'],
};

export function parseFinancialsArgs(args = {}) {
  const ticker = str(args.ticker).toUpperCase();
  const cik = str(args.cik).replace(/\D/g, '');
  if (!ticker && !cik) throw bad('invalid_query', 'Send ticker (for example AAPL) or cik.');
  if (ticker && !/^[A-Z][A-Z0-9.\-]{0,9}$/.test(ticker)) throw bad('invalid_query', 'ticker must look like a stock symbol, for example AAPL or BRK-B.');
  if (cik && cik.length > 10) throw bad('invalid_query', 'cik must be up to 10 digits.');
  const period = (str(args.period) || 'annual').toLowerCase();
  if (!['annual', 'quarterly'].includes(period)) throw bad('invalid_period', 'period must be annual or quarterly.');
  let limit = 4;
  if (args.limit != null && args.limit !== '') {
    limit = Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 12) throw bad('invalid_limit', 'limit must be an integer from 1 to 12.');
  }
  return { ticker: ticker || null, cik: cik ? cik.padStart(10, '0') : null, period, limit };
}

function days(a, b) {
  return (Date.parse(b) - Date.parse(a)) / 86400_000;
}

export function shapeFinancials(conceptData, period, limit) {
  const wantFlow = (f) => {
    if (!f.start) return false;
    const d = days(f.start, f.end);
    return period === 'annual' ? d >= 350 && d <= 380 : d >= 80 && d <= 100;
  };
  const latestBy = (facts, keyFn) => {
    const map = new Map();
    for (const f of facts) {
      const k = keyFn(f);
      const prev = map.get(k);
      if (!prev || String(f.filed) > String(prev.filed)) map.set(k, f);
    }
    return map;
  };
  const series = {};
  for (const [field, [, , , kind]] of Object.entries(CONCEPTS)) {
    const facts = (conceptData[field] || []).filter((f) => /^(10-K|10-Q|20-F|40-F)/.test(String(f.form || '')) && Number.isFinite(Number(f.val)));
    series[field] = kind === 'flow'
      ? latestBy(facts.filter(wantFlow), (f) => f.end)
      : latestBy(facts, (f) => f.end);
  }
  const ends = new Set([...series.revenue.keys(), ...series.net_income.keys()]);
  const periods = [...ends].sort().reverse().slice(0, limit).map((end) => {
    const anchor = series.revenue.get(end) || series.net_income.get(end);
    const row = { period_start: anchor.start || null, period_end: end, form: anchor.form || null, filed: anchor.filed || null };
    for (const field of Object.keys(CONCEPTS)) {
      const f = series[field].get(end);
      row[field === 'eps_diluted' ? 'eps_diluted_usd' : field + '_usd'] = f ? Number(f.val) : null;
    }
    row.free_cash_flow_usd = row.operating_cash_flow_usd != null && row.capex_usd != null ? row.operating_cash_flow_usd - row.capex_usd : null;
    return row;
  });
  return periods;
}

export async function companyFinancialsTool(query, ctx) {
  const sec = ctx.providers?.sec_edgar;
  if (!sec) throw new HttpError(500, 'internal', 'SEC provider missing.');
  let cik = query.cik;
  let name = null;
  let ticker = query.ticker;
  const candidates = await sec.findCandidates({ ticker: query.ticker || '', cik: query.cik || '' });
  const hit = first(candidates);
  if (!cik) {
    if (!hit) throw new HttpError(404, 'no_match', 'No SEC filer for ticker ' + query.ticker + '. You were not charged.', { refund: true });
    cik = hit.cik;
  }
  if (hit) { name = hit.name || null; ticker = ticker || hit.ticker || null; }
  const jobs = [];
  for (const [field, [tax, tags, unit]] of Object.entries(CONCEPTS)) {
    for (const tag of tags) jobs.push({ field, tag, tax, unit });
  }
  const conceptData = {};
  const fetched = await Promise.allSettled(jobs.map((job) => sec.secFetch('https://data.sec.gov/api/xbrl/companyconcept/CIK' + cik + '/' + job.tax + '/' + job.tag + '.json')));
  let sharesOutstanding = null;
  fetched.forEach((r, i) => {
    if (r.status !== 'fulfilled') return;
    const job = jobs[i];
    name = name || r.value.entityName || null;
    const facts = r.value.units?.[job.unit] || [];
    conceptData[job.field] = [...(conceptData[job.field] || []), ...facts];
  });
  try {
    const dei = await sec.secFetch('https://data.sec.gov/api/xbrl/companyconcept/CIK' + cik + '/dei/EntityCommonStockSharesOutstanding.json');
    const facts = dei.units?.shares || [];
    const last = facts.reduce((a, b) => (!a || String(b.end) > String(a.end) ? b : a), null);
    if (last) sharesOutstanding = { value: Number(last.val), as_of: last.end };
  } catch {
    // Not every filer reports this cover-page fact.
  }
  const periods = shapeFinancials(conceptData, query.period, query.limit);
  if (!periods.length) throw new HttpError(404, 'no_data', 'No XBRL financial statements found for this filer (funds, foreign filers and very new listings may not report them). You were not charged.', { refund: true });
  return {
    company: name,
    cik,
    ticker,
    period_type: query.period,
    currency: 'USD',
    periods,
    shares_outstanding: sharesOutstanding,
    notes: [
      'Values are as reported in 10-K and 10-Q XBRL data; the latest filing wins when a figure was restated.',
      query.period === 'quarterly' ? 'Quarterly rows are 3-month periods; many companies do not file a separate fourth-quarter figure.' : 'Annual rows are fiscal years (about 12 months ending on period_end).',
      'Free cash flow = operating cash flow minus capital expenditures (purchases of property, plant and equipment).',
    ],
    sec_filings_url: 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=' + cik,
    source: 'SEC EDGAR XBRL company concept API (data.sec.gov)',
    as_of: new Date().toISOString(),
  };
}

/* ---------------- Registry: one entry per tool, used by MCP, REST and the stdio server ---------------- */

/** The data modules verify_asset fans out across, passed in so verify.js has no import cycle and tests can stub them. */
const VERIFY_MODULES = { propertyLookup, propertyRiskTool, insuranceEstimateTool, areaDemographicsTool, parseAreaArgs, buildingPermitsTool, zipHousingTrendsTool, stockQuotes, companyFinancialsTool, parseFinancialsArgs, insiderTradesTool, earningsCalendarTool, parseTokenVerdictArgs, tokenVerdictTool };

export const DATA_TOOLS = [
  { name: 'crypto_quote', priceKey: 'cryptoQuote', parse: parseCryptoArgs, run: cryptoQuoteTool },
  { name: 'company_financials', priceKey: 'companyFinancials', parse: parseFinancialsArgs, run: companyFinancialsTool },
  { name: 'sec_search', priceKey: 'secSearch', parse: parseSecSearchArgs, run: secSearchTool },
  { name: 'economic_indicator', priceKey: 'economicIndicator', parse: parseIndicatorArgs, run: economicIndicatorTool },
  { name: 'fx_rate', priceKey: 'fxRate', parse: parseFxArgs, run: fxRateTool },
  { name: 'weather_forecast', priceKey: 'weatherForecast', parse: parseWeatherArgs, run: weatherTool },
  { name: 'flood_zone', priceKey: 'floodZone', parse: (a) => parseLocation(a), run: floodZoneTool },
  { name: 'fire_zone', priceKey: 'fireZone', parse: (a) => parseLocation(a), run: fireZoneTool },
  { name: 'property_risk', priceKey: 'propertyRisk', parse: (a) => parseLocation(a), run: propertyRiskTool },
  { name: 'insurance_estimate', priceKey: 'insuranceEstimate', parse: (a) => parseLocation(a, { requireAddress: true }), run: insuranceEstimateTool },
  { name: 'area_demographics', priceKey: 'areaDemographics', parse: parseAreaArgs, run: areaDemographicsTool },
  ...DATA_TOOLS_2,
  { name: 'verify_asset', priceKey: 'verifyAsset', parse: parseVerifyArgs, run: (query, ctx) => verifyAssetTool(query, { ...ctx, modules: ctx.modules || VERIFY_MODULES }) },
];

export const DATA_TOOL_MAP = new Map(DATA_TOOLS.map((t) => [t.name, t]));

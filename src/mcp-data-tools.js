import { PRICES } from './prices.js';

/**
 * MCP definitions for the data tools added in 1.3.0 (see src/data-tools.js).
 * Built by a factory so they share the price label, billing fields and auth note
 * with the original tools in src/mcp-tools.js.
 */

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

const S = (type, description, examples, extra = {}) => ({ type, description, examples, ...extra });
const O = (description, examples) => ({ type: 'object', description, examples });
const A = (description, examples) => ({ type: 'array', description, examples });

const LOCATION_PROPS = {
  address: S('string', 'Full US street address with house number, street, city, and state or ZIP. Send this or lat and lon.', ['233 S Wacker Dr, Chicago, IL 60606'], { minLength: 8, maxLength: 200 }),
  lat: S('number', 'Latitude in decimal degrees (WGS84). Use with lon instead of address.', [38.8977], { minimum: -15, maximum: 72 }),
  lon: S('number', 'Longitude in decimal degrees (WGS84), negative in the western hemisphere. Use with lat.', [-77.0365], { minimum: -180, maximum: 180 }),
};

const PLACE_OUT = {
  query: S('string', 'Address or coordinates as sent.', ['233 S Wacker Dr, Chicago, IL 60606']),
  matched_address: S(['string', 'null'], 'Normalized address from the US Census Geocoder, or null for coordinates.', ['233 S WACKER DR, CHICAGO, IL, 60606']),
  location: O('lat and lon used for the lookup.', [{ lat: 41.878, lon: -87.636 }]),
};

export function dataToolDefs({ priceLabel, billed, authNote, balanceNote }) {
  const tail = (key) => 'Price: ' + priceLabel(PRICES[key].credits) + ' on success. ' + balanceNote + ' ' + authNote + ' The JSON result matches outputSchema.';
  const def = ({ name, title, key, text, input, required = [], minProperties, output, requiredOut }) => ({
    name,
    title,
    description: text + ' ' + tail(key),
    annotations: READ_ONLY,
    inputSchema: { type: 'object', additionalProperties: false, description: 'Arguments for ' + name + '.', properties: input, required, ...(minProperties ? { minProperties } : {}) },
    outputSchema: { type: 'object', additionalProperties: true, description: 'Result plus the price and remaining balance.', properties: { ...output, ...billed }, required: [...requiredOut, 'credits_charged', 'balance_credits', 'balance_usd', 'latency_ms', 'request_id'] },
  });

  return [
    def({
      name: 'crypto_quote', title: 'Get live crypto quotes', key: 'cryptoQuote',
      text: 'Live crypto prices in USD from Coinbase Exchange public market data: last price, bid, ask, 24-hour change, open, high, low, 24-hour and 30-day volume for up to 10 coins in one call. Use it when an agent needs a current crypto price or spread. Do not use it for stocks (stock_quote), currency exchange rates (fx_rate), or a mixed crypto plus SEC snapshot (market_pulse). Coins without a Coinbase USD market come back in warnings.',
      input: { symbols: S('string', 'Comma-separated crypto symbols, 1 to 10. Defaults to BTC,ETH,SOL.', ['BTC,ETH,SOL'], { maxLength: 120 }) },
      output: { quotes: A('One quote per coin: symbol, pair, price_usd, bid_usd, ask_usd, change_24h_pct, open/high/low_24h_usd, volume_24h, volume_30d, trade_time.', [[{ symbol: 'BTC', price_usd: 89000.12 }]]), warnings: A('Coins that had no market.', [[]]), source: S('string', 'Data source.', ['Coinbase Exchange public market data']), as_of: S('string', 'ISO-8601 time of the lookup.', ['2026-12-15T00:00:00.000Z']) },
      requiredOut: ['quotes', 'warnings', 'source', 'as_of'],
    }),
    def({
      name: 'company_financials', title: 'Get company financial statements (SEC XBRL)', key: 'companyFinancials',
      text: 'Key financial statement figures for a US-listed company from SEC EDGAR XBRL data: revenue, net income, operating income, diluted EPS, operating cash flow, capital expenditures, free cash flow, total assets, liabilities, shareholders equity, cash, and shares outstanding, by fiscal year or quarter. Use it to compare growth, margins or balance sheets. Do not use it for the latest stock price (stock_quote), the filing list and company address (records_entity), or searching filing text (sec_search). Funds and some foreign filers have no XBRL statements; that fails with no_data and is not charged.',
      input: {
        ticker: S('string', 'US stock ticker, for example AAPL. Send ticker or cik.', ['AAPL'], { maxLength: 10 }),
        cik: S('string', 'SEC Central Index Key, up to 10 digits. Use instead of ticker.', ['320193'], { maxLength: 10 }),
        period: S('string', 'annual (fiscal years, default) or quarterly (3-month periods).', ['annual'], { enum: ['annual', 'quarterly'], default: 'annual' }),
        limit: S('integer', 'How many periods to return, newest first, 1 to 12. Default 4.', [4], { minimum: 1, maximum: 12, default: 4 }),
      },
      minProperties: 1,
      output: { company: S('string', 'Company name.', ['Apple Inc.']), cik: S('string', '10-digit CIK.', ['0000320193']), ticker: S(['string', 'null'], 'Ticker.', ['AAPL']), period_type: S('string', 'annual or quarterly.', ['annual']), currency: S('string', 'Always USD.', ['USD']), periods: A('Newest first: period_start, period_end, form, filed, revenue_usd, net_income_usd, operating_income_usd, eps_diluted_usd, operating_cash_flow_usd, capex_usd, free_cash_flow_usd, total_assets_usd, total_liabilities_usd, shareholders_equity_usd, cash_usd.', [[{ period_end: '2025-09-27', revenue_usd: 416161000000 }]]), shares_outstanding: O('Latest cover-page shares outstanding: value and as_of.', [{ value: 14776353000, as_of: '2025-10-17' }]), notes: A('How to read the figures.', [['Free cash flow = operating cash flow minus capital expenditures.']]), source: S('string', 'Data source.', ['SEC EDGAR XBRL company concept API (data.sec.gov)']) },
      requiredOut: ['company', 'cik', 'period_type', 'periods', 'source'],
    }),
    def({
      name: 'sec_search', title: 'Search the text of SEC filings', key: 'secSearch',
      text: 'Full-text search across SEC EDGAR filings since 2001 (10-K, 10-Q, 8-K, S-1, proxy statements and more). Returns matching filings with company, CIK, form, filing date, period, and links to the document and filing index. Use it to find which companies mention a topic, risk, customer or deal. Do not use it for a single company profile (records_entity), financial figures (company_financials), or general web pages and news (web_search).',
      input: {
        query: S('string', 'Words to find. Wrap an exact phrase in double quotes, for example "tariff impact".', ['"data center" capacity'], { minLength: 2, maxLength: 200 }),
        forms: S('string', 'Optional comma list of form types, for example 10-K,8-K.', ['10-K'], { maxLength: 120 }),
        from: S('string', 'Optional start filing date, YYYY-MM-DD.', ['2026-01-01'], { pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
        to: S('string', 'Optional end filing date, YYYY-MM-DD.', ['2026-12-14'], { pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
        cik: S('string', 'Optional CIK to search one company only.', ['320193'], { maxLength: 10 }),
        count: S('integer', 'How many filings to return, 1 to 20. Default 10.', [10], { minimum: 1, maximum: 20, default: 10 }),
      },
      required: ['query'],
      output: { query: S('string', 'Query as sent.', ['tariff']), total_matches: S('integer', 'Total filings that match.', [116]), hits: A('Filings: company, cik, form, filed, period_ending, description, document_url, filing_index_url, business_location.', [[{ company: 'TE Connectivity plc (TEL)', form: '10-K', filed: '2026-11-09' }]]), note: S('string', 'Usage note.', ['Open a document with web_read.']), source: S('string', 'Data source.', ['SEC EDGAR full-text search (efts.sec.gov)']), as_of: S('string', 'ISO-8601 time.', ['2026-12-15T00:00:00.000Z']) },
      requiredOut: ['query', 'total_matches', 'hits', 'source'],
    }),
    def({
      name: 'economic_indicator', title: 'Get a US economic indicator (rates, inflation, jobs)', key: 'economicIndicator',
      text: 'Latest value, change, year-over-year change and recent history for a key US economic series from FRED (Federal Reserve Bank of St. Louis): fed funds rate, prime rate, 3-month/2-year/10-year/30-year Treasury yields, the 10y-2y spread, 30-year and 15-year mortgage rates (Freddie Mac), CPI and core CPI inflation, PCE prices, unemployment, nonfarm payrolls, jobless claims, GDP, real GDP growth, housing starts and retail sales. Use it for macro context in a market brief or a mortgage or real estate decision. Do not use it for stock or crypto prices (stock_quote, crypto_quote) or currency rates (fx_rate).',
      input: {
        indicator: S('string', 'Series name or FRED id: unemployment, cpi, core_cpi, pce, payrolls, jobless_claims, fed_funds, fed_funds_daily, prime_rate, treasury_3m, treasury_2y, treasury_10y, treasury_30y, yield_curve, mortgage_30y, mortgage_15y, gdp, gdp_growth, housing_starts, retail_sales.', ['mortgage_30y'], { maxLength: 40 }),
        observations: S('integer', 'How many recent data points to return, newest first, 1 to 60. Default 12.', [12], { minimum: 1, maximum: 60, default: 12 }),
      },
      required: ['indicator'],
      output: { indicator: S('string', 'FRED series id.', ['MORTGAGE30US']), name: S('string', 'Series name.', ['30-year fixed mortgage rate (PMMS)']), units: S('string', 'Units.', ['percent']), frequency: S('string', 'daily, weekly, monthly or quarterly.', ['weekly']), latest: O('Newest date and value.', [{ date: '2026-12-11', value: 6.2 }]), previous: O('Prior date and value.', [{ date: '2026-12-04', value: 6.25 }]), change: S(['number', 'null'], 'latest minus previous.', [-0.05]), yoy_change_pct: S(['number', 'null'], 'Year-over-year percent change for price indexes (inflation), else null.', [2.9]), observations: A('Recent points, newest first.', [[{ date: '2026-12-11', value: 6.2 }]]), source: S('string', 'Original source agency.', ['Freddie Mac Primary Mortgage Market Survey']), attribution: S('string', 'Attribution text.', ['Data from FRED, Federal Reserve Bank of St. Louis.']) },
      requiredOut: ['indicator', 'name', 'latest', 'observations', 'source'],
    }),
    def({
      name: 'fx_rate', title: 'Get currency exchange rates', key: 'fxRate',
      text: 'Currency exchange rates from the European Central Bank reference rates (about 30 major currencies), latest or for any working day since 1999, with optional amount conversion. Use it to convert prices or compare currencies. Do not use it for crypto (crypto_quote) or for live tradable FX quotes: ECB rates are published once per working day.',
      input: {
        base: S('string', 'Base currency, 3-letter code. Default USD.', ['USD'], { minLength: 3, maxLength: 3 }),
        symbols: S('string', 'Comma list of target currencies, 1 to 15. Default EUR,GBP,JPY,CAD,CNY,MXN.', ['EUR,JPY'], { maxLength: 80 }),
        amount: S('number', 'Optional amount of base currency to convert. Default 1.', [100], { exclusiveMinimum: 0 }),
        date: S('string', 'Optional historical date YYYY-MM-DD (1999-01-04 or later). Omit for the latest rates.', ['2026-01-02'], { pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
      },
      output: { base: S('string', 'Base currency.', ['USD']), amount: S('number', 'Amount converted.', [1]), rate_date: S('string', 'ECB rate date.', ['2026-12-14']), rates: O('Target currency to amount.', [{ EUR: 0.92989 }]), note: S('string', 'What the rates are.', ['ECB reference rates.']), source: S('string', 'Data source.', ['European Central Bank via Frankfurter']) },
      requiredOut: ['base', 'rate_date', 'rates', 'source'],
    }),
    def({
      name: 'weather_forecast', title: 'Get the US weather forecast and alerts', key: 'weatherForecast',
      text: 'Day and night weather forecast (temperature, chance of rain, wind, short and detailed forecast) plus active watches and warnings for a US address or coordinates, from the US National Weather Service. Use it for site visits, showings, deliveries, construction or event planning. Do not use it outside the US (no coverage, not charged) or for long-term climate or hazard risk (property_risk).',
      input: { ...LOCATION_PROPS, periods: S('integer', 'How many forecast periods (each a day or a night), 1 to 14. Default 6.', [6], { minimum: 1, maximum: 14, default: 6 }) },
      minProperties: 1,
      output: { ...PLACE_OUT, near: S(['string', 'null'], 'Nearest city and state.', ['Chicago, IL']), time_zone: S(['string', 'null'], 'IANA time zone.', ['America/Chicago']), periods: A('Forecast periods: name, start, temperature, temperature_unit, precipitation_chance_pct, wind, short_forecast, detailed_forecast.', [[{ name: 'Tonight', temperature: 28, short_forecast: 'Mostly Clear' }]]), active_alerts: A('Active NWS alerts: event, severity, headline, effective, expires. Null if alerts were unavailable.', [[]]), source: S('string', 'Data source.', ['US National Weather Service (api.weather.gov)']) },
      requiredOut: ['query', 'location', 'periods', 'source'],
    }),
    def({
      name: 'flood_zone', title: 'Check the FEMA flood zone for a US location', key: 'floodZone',
      text: 'FEMA flood zone at a US address or point from the National Flood Hazard Layer: zone (A, AE, V, X and so on), subtype, whether it is a Special Flood Hazard Area, base flood elevation, map panel, and a plain-English meaning for insurance and lending. Use it to screen a property or lead for flood risk cheaply. Do not use it for all hazards (property_risk), an insurance cost range (insurance_estimate), or neighborhood figures (property_lookup, area_demographics).',
      input: LOCATION_PROPS,
      minProperties: 1,
      output: { ...PLACE_OUT, zone: S(['string', 'null'], 'FEMA flood zone, or null when no map panel covers the point.', ['X']), zone_subtype: S(['string', 'null'], 'Zone subtype, such as 0.2 PCT ANNUAL CHANCE FLOOD HAZARD.', [null]), special_flood_hazard_area: S(['boolean', 'null'], 'True inside the 1% annual chance floodplain.', [false]), base_flood_elevation_ft: S(['number', 'null'], 'Base flood elevation when FEMA published one.', [null]), firm_panel: S(['string', 'null'], 'FEMA map (DFIRM) id.', ['17031C']), meaning: S(['string', 'null'], 'Plain-English meaning.', ['Outside the 1% annual chance floodplain.']), source: S('string', 'Data source.', ['FEMA National Flood Hazard Layer']) },
      requiredOut: ['query', 'location', 'zone', 'special_flood_hazard_area', 'source'],
    }),
    def({
      name: 'fire_zone', title: 'Check wildfire risk and the California fire hazard zone', key: 'fireZone',
      text: 'Wildfire risk for a US address or point: the FEMA National Risk Index wildfire rating and national percentile score for the census tract (all 50 states), plus the official CAL FIRE Fire Hazard Severity Zone (Moderate, High, Very High; 2025 maps, state and local responsibility areas) for California locations. Use it for disclosures, insurance screening and lead qualification. Do not use it for flood (flood_zone), all hazards (property_risk), or a premium range (insurance_estimate). Tract ratings are not parcel ratings.',
      input: LOCATION_PROPS,
      minProperties: 1,
      output: { ...PLACE_OUT, state: S(['string', 'null'], 'State code.', ['CA']), summary: S('string', 'One-line plain-English summary.', ['CAL FIRE zone: Very High (LRA).']), california_fire_hazard_zone: O('California only: zone, map_label, responsibility_area (SRA or LRA), in_hazard_zone, note, source. Null outside California.', [{ zone: 'Very High', responsibility_area: 'LRA' }]), wildfire_risk: O('FEMA NRI wildfire: rating, score (0 to 100 national percentile), census_tract, county, version, source.', [{ rating: 'Relatively Moderate', score: 95.2 }]), notes: A('How to read the result.', [['NRI scores are national percentiles for the census tract.']]), sources: A('Data sources used.', [['FEMA National Risk Index (census tract)']]), warnings: A('Parts that were unavailable.', [[]]) },
      requiredOut: ['query', 'location', 'summary', 'wildfire_risk', 'sources', 'warnings'],
    }),
    def({
      name: 'property_risk', title: 'Get the all-hazard risk profile for a US location', key: 'propertyRisk',
      text: 'Natural hazard risk for a US address or point from the FEMA National Risk Index: overall risk and expected annual loss ratings, social vulnerability and community resilience, and ratings plus national percentile scores for 18 hazards (wildfire, inland and coastal flooding, hurricane, tornado, hail, strong wind, earthquake, landslide, winter weather, ice storm, cold wave, heat wave, drought, lightning, tsunami, volcano, avalanche), sorted riskiest first, plus the FEMA flood zone and, in California, the CAL FIRE hazard zone. Use it for due diligence, underwriting screens or relocation research. Do not use it for an insurance price range (insurance_estimate) or neighborhood demographics (area_demographics). Ratings describe the census tract, not the parcel.',
      input: LOCATION_PROPS,
      minProperties: 1,
      output: { ...PLACE_OUT, state: S(['string', 'null'], 'State code.', ['IL']), county: S(['string', 'null'], 'County name.', ['Cook']), census_tract: S(['string', 'null'], 'Census tract FIPS.', ['17031839100']), overall: O('risk_rating, risk_score, expected_annual_loss_rating, social_vulnerability_rating, community_resilience_rating.', [{ risk_rating: 'Relatively High' }]), top_hazards: A('Hazards rated Relatively High or Very High.', [['Tornado']]), hazards: A('Every applicable hazard: hazard, code, rating, score, riskiest first.', [[{ hazard: 'Tornado', rating: 'Relatively High', score: 91.2 }]]), flood_zone: O('FEMA zone, subtype, special_flood_hazard_area, meaning. Null if unavailable.', [{ zone: 'X' }]), california_fire_hazard_zone: O('CAL FIRE zone for California, else null.', [null]), sources: A('Data sources used.', [['FEMA National Risk Index (census tract)']]), warnings: A('Parts that were unavailable.', [[]]) },
      requiredOut: ['query', 'location', 'overall', 'hazards', 'sources', 'warnings'],
    }),
    def({
      name: 'insurance_estimate', title: 'Estimate home insurance cost for a US address', key: 'insuranceEstimate',
      text: 'An honest estimate, not a quote, of what home insurance may cost at a US address: a homeowners (HO-3) annual premium range built from the published state average (NAIC data for 2023) adjusted by FEMA National Risk Index hazards for the census tract and the CAL FIRE zone in California; a renters range; the FEMA flood zone, whether lenders likely require flood insurance, and the real distribution of NFIP flood policy costs paid in that ZIP code (OpenFEMA); plus the earthquake rating. The formula and sources are in the result. Use it to budget a deal or flag insurance-heavy properties. Do not use it as a binding quote or for commercial property. Requires a street address.',
      input: { address: LOCATION_PROPS.address },
      required: ['address'],
      output: { ...PLACE_OUT, state: S('string', 'State code.', ['IL']), estimate_not_quote: S('boolean', 'Always true.', [true]), disclaimer: S('string', 'What the estimate is not.', ['Estimate only, not a quote.']), homeowners: O('annual_low_usd, annual_typical_usd, annual_high_usd, state_average_usd, us_average_usd, risk_factor, drivers, basis.', [{ annual_typical_usd: 1560 }]), renters: O('annual_low_usd, annual_typical_usd, annual_high_usd, basis.', [{ annual_typical_usd: 155 }]), flood: O('zone, special_flood_hazard_area, likely_required_by_lender, meaning, nfip_policies_in_zip (policies, p25_usd, median_usd, p75_usd), note.', [{ zone: 'X', likely_required_by_lender: false }]), earthquake: O('NRI earthquake rating and a note that standard policies exclude it.', [{ rating: 'Very Low' }]), method: S('string', 'The exact estimate formula.', ['typical = state average x ...']), sources: A('Data sources used.', [['NAIC average premiums 2023']]), warnings: A('Parts that were unavailable.', [[]]) },
      requiredOut: ['query', 'estimate_not_quote', 'homeowners', 'flood', 'method', 'sources', 'warnings'],
    }),
    def({
      name: 'area_demographics', title: 'Get Census demographics for a ZIP, county or state', key: 'areaDemographics',
      text: 'US Census Bureau American Community Survey 5-year figures for a ZIP code, county or state: population, median age, households, share with a bachelors degree, median household and per-capita income, poverty and unemployment rates, median home value, median rent, median year built, housing units, owner-occupied and vacancy rates. Use it to size up a market, compare areas, or qualify real estate and lending leads. Do not use it for one street address (property_lookup gives census-tract figures), hazards (property_risk), or live economic data (economic_indicator). Uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.',
      input: {
        zip: S('string', '5-digit ZIP code (Census ZCTA). Send exactly one of zip, county_fips or state.', ['95603'], { pattern: '^\\d{5}$' }),
        county_fips: S('string', '5-digit county FIPS code (2-digit state plus 3-digit county), for example 06061 for Placer County, CA.', ['06061'], { pattern: '^\\d{5}$' }),
        state: S('string', '2-letter state code, for example CA.', ['CA'], { minLength: 2, maxLength: 2 }),
      },
      minProperties: 1,
      output: { area: O('scope, name, and the code sent.', [{ scope: 'zip_code_tabulation_area', name: 'ZCTA5 95603', zip: '95603' }]), people: O('population, median_age, households, bachelors_or_higher_pct.', [{ population: 28432 }]), income: O('median_household_income_usd, per_capita_income_usd, poverty_rate_pct, unemployment_rate_pct.', [{ median_household_income_usd: 85357 }]), housing: O('median_home_value_usd, median_gross_rent_usd, median_year_built, housing_units, owner_occupied_pct, vacancy_pct.', [{ median_home_value_usd: 640000 }]), survey: S('string', 'ACS vintage.', ['American Community Survey 2024 5-year estimates']), attribution: S('string', 'Required Census attribution.', ['This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.']), source: S('string', 'Data source.', ['US Census Bureau ACS 5-year']) },
      requiredOut: ['area', 'people', 'income', 'housing', 'survey', 'attribution'],
    }),
    def({
      name: 'insider_trades', title: 'Get insider buys and sells (SEC Form 4)', key: 'insiderTrades',
      text: 'Recent insider trades from SEC Form 4 filings: who traded (name and role, such as CEO or director), the date, open-market buy or sale or award, shares, price, dollar value, shares owned after, and whether the trade was under a 10b5-1 plan. Send ticker for one company, or leave it out for the newest Form 4 filings across the whole market. Set buys_only true to keep only open-market purchases, the signal most traders watch. Do not use it for the company filing list (records_entity), financial statements (company_financials), or congressional trades (not offered). Insiders file within 2 business days of a trade.',
      input: {
        ticker: S('string', 'US stock ticker, for example NVDA. Leave out for a market-wide feed of the newest filings.', ['NVDA'], { maxLength: 10 }),
        limit: S('integer', 'How many filings to return, newest first, 1 to 20. Default 10.', [10], { minimum: 1, maximum: 20, default: 10 }),
        buys_only: S('boolean', 'true keeps only filings with an open-market purchase (code P).', [false], { default: false }),
      },
      output: { scope: S('string', 'ticker or market.', ['ticker']), ticker: S(['string', 'null'], 'Ticker sent.', ['NVDA']), company: S(['string', 'null'], 'Company name for a ticker.', ['NVIDIA CORP']), summary: O('filings, open_market_buys, open_market_buy_value_usd, open_market_sales, open_market_sale_value_usd.', [{ filings: 10, open_market_sales: 4 }]), filings: A('Newest first: filed, url, issuer, ticker, owners (name, roles), rule_10b5_1_plan, transactions (date, code, type, shares, price_usd, value_usd, direction, shares_owned_after, ownership), derivative_transactions.', [[{ filed: '2026-12-11', issuer: 'NVIDIA CORP' }]]), notes: A('How to read the codes.', [['P is an open-market buy.']]), source: S('string', 'Data source.', ['SEC EDGAR Form 4 filings (sec.gov)']) },
      requiredOut: ['scope', 'summary', 'filings', 'source'],
    }),
    def({
      name: 'earnings_calendar', title: 'Get past and estimated next earnings dates', key: 'earningsCalendar',
      text: 'Earnings dates for up to 5 US-listed companies from SEC filings: the dates of recent earnings releases (Form 8-K, Item 2.02) with links, the latest 10-Q and 10-K, and an estimated next earnings date with a plus or minus 7 day window, based on when the company reported the same quarter last year. The estimate is labeled as an estimate, not a confirmed date. Do not use it for financial figures (company_financials) or for a market-wide calendar of all companies (not offered).',
      input: { tickers: S('string', 'Comma-separated US tickers, 1 to 5.', ['AAPL,MSFT'], { maxLength: 60 }) },
      output: { companies: A('One per ticker: ticker, company, fiscal_year_end, next_earnings_estimate (date, window_start, window_end, basis), recent_earnings_releases (date, url), recent_reports (form, filed, period_end).', [[{ ticker: 'AAPL', next_earnings_estimate: { date: '2027-01-28' } }]]), notes: A('How the estimate works.', [['next_earnings_estimate is our estimate.']]), source: S('string', 'Data source.', ['SEC EDGAR company submissions (data.sec.gov)']) },
      requiredOut: ['companies', 'notes', 'source'],
    }),
    def({
      name: 'building_permits', title: 'Get new housing permits for a county, metro or city', key: 'buildingPermits',
      text: 'New privately owned housing units authorized by building permits, from the US Census Bureau Building Permits Survey: the latest month, the same month a year ago, year to date versus last year, split into single-family, 2 to 4 unit and 5+ unit buildings, with permit values. Send exactly one of county_fips, cbsa (metro code) or city with state. Covers new residential construction nationwide. Do not use it for remodels, commercial permits or individual permit records (not offered), or for prices (zip_housing_trends). Census publishes each month about 6 to 7 weeks after it ends.',
      input: {
        county_fips: S('string', '5-digit county FIPS code, for example 06061 for Placer County, CA.', ['06061'], { pattern: '^\\d{5}$' }),
        cbsa: S('string', '5-digit metro (CBSA) code, for example 40900 for Sacramento-Roseville-Folsom.', ['40900'], { pattern: '^\\d{5}$' }),
        city: S('string', 'City or town name, used with state.', ['Austin'], { maxLength: 60 }),
        state: S('string', '2-letter state code, required with city.', ['TX'], { minLength: 2, maxLength: 2 }),
      },
      minProperties: 1,
      output: { area: O('The area sent and its Census name.', [{ cbsa: '40900', name: 'Sacramento-Roseville-Folsom  CA' }]), latest_month: S('string', 'YYYY-MM of the newest data.', ['2026-10']), month: O('total_units, total_value_usd, single_family_units, two_to_four_units, five_plus_units, by_structure.', [{ total_units: 487 }]), month_year_ago: O('Same fields for the same month last year.', [{ total_units: 520 }]), month_change_pct: S(['number', 'null'], 'Change versus the same month last year.', [-6.3]), year_to_date: O('Same fields, January through latest_month.', [{ total_units: 6100 }]), year_to_date_prior_year: O('Same period last year.', [{ total_units: 5900 }]), year_to_date_change_pct: S(['number', 'null'], 'Year-to-date change.', [3.4]), notes: A('Coverage notes.', [['New residential construction only.']]), source: S('string', 'Data source.', ['US Census Bureau Building Permits Survey']) },
      requiredOut: ['area', 'latest_month', 'month', 'source'],
    }),
    def({
      name: 'zip_housing_trends', title: 'Get home price and rent trends for a ZIP code', key: 'zipHousingTrends',
      text: 'Housing trends for a US ZIP code from free government data: the FHFA House Price Index for the three-digit ZIP area (1-, 3- and 5-year price change and the last 8 quarters) and US Census figures for the exact ZIP (median home value and rent now versus 5 and 10 years earlier, renter share and vacancy). Use it to judge whether a market is rising or cooling. Do not use it for one property (property_lookup), demographics (area_demographics) or monthly listing prices (not offered). Census numbers are 5-year averages that trail the market.',
      input: { zip: S('string', '5-digit US ZIP code, for example 95603.', ['95603'], { pattern: '^\\d{5}$' }) },
      output: { zip: S('string', 'ZIP sent.', ['95603']), prices: O('fhfa_house_price_index: area, index_type, latest_quarter, index_latest, change_1y_pct, change_3y_pct, change_5y_pct, last_8_quarters.', [{ fhfa_house_price_index: { change_1y_pct: 0.2 } }]), census_trend: O('latest, five_years_earlier, ten_years_earlier, home_value_change_5y_pct, rent_change_5y_pct, home_value_change_10y_pct, rent_change_10y_pct.', [{ rent_change_5y_pct: 22.1 }]), notes: A('How to read the figures.', [['Census figures trail the market.']]), warnings: A('Missing data.', [[]]), sources: A('Data sources.', [['FHFA House Price Index', 'US Census Bureau ACS 5-year']]) },
      requiredOut: ['zip', 'census_trend', 'sources'],
    }),
    def({
      name: 'page_read', title: 'Read a web page as text (cheapest)', key: 'pageRead',
      text: 'The cheapest way to read a public web page: returns the title, description and the main text as clean Markdown, up to max_chars. It checks the site robots.txt first and will not read pages the site asks bots to skip (not charged). No JavaScript rendering and no links list. Do not use it when you need the page links (web_read), PDFs (pdf_extract) or pages that need a real browser (page_screenshot).',
      input: {
        url: S('string', 'Public http or https URL.', ['https://www.sec.gov/about'], { maxLength: 2000 }),
        max_chars: S('integer', 'Maximum Markdown characters, 500 to 20000. Default 8000.', [8000], { minimum: 500, maximum: 20000, default: 8000 }),
      },
      required: ['url'],
      output: { url: S('string', 'URL sent.', ['https://www.sec.gov/about']), final_url: S('string', 'URL after redirects.', ['https://www.sec.gov/about']), title: S('string', 'Page title.', ['About the SEC']), markdown: S('string', 'Main text as Markdown.', ['# About the SEC']), word_count: S('integer', 'Words in markdown.', [812]), truncated: S('boolean', 'True when cut at max_chars.', [false]), robots_txt: S('string', 'Whether robots.txt was found and allowed the page.', ['checked, allowed']) },
      requiredOut: ['url', 'title', 'markdown', 'word_count', 'truncated'],
    }),
    def({
      name: 'token_verdict', title: 'Pre-trade risk grade for a crypto token or wallet', key: 'tokenVerdict',
      text: 'Call this before a trade: returns a risk grade A to F with a 0 to 100 score, plain reasons, every check with pass, warn, fail or unavailable, and a price and liquidity snapshot. Solana (default) checks mint and freeze authority, Token-2022 taxes and permanent delegates, holder concentration, liquidity, liquidity against market value, token age and sell activity (honeypot hint). EVM chains (ethereum, base, bsc, arbitrum, polygon) check upgradeable proxies, owner and renounce status, mint, blacklist, pause and tax functions in the code, and DEX liquidity. EVM chains are best effort: free public RPCs often rate limit, and then the call fails and is refunded. Wallet addresses get a history check. Checks that could not run are listed as unavailable, never guessed. A risk signal only: not financial advice and not a guarantee. Do not use it for price quotes (crypto_quote) or as proof a token is safe.',
      input: {
        address: S('string', 'Token mint or contract address, or a wallet address. Solana base58 or EVM 0x address.', ['JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'], { minLength: 32, maxLength: 44 }),
        chain: S('string', 'Chain: solana (default for base58), ethereum (default for 0x), base, bsc, arbitrum or polygon.', ['solana'], { enum: ['solana', 'ethereum', 'base', 'bsc', 'arbitrum', 'polygon'] }),
        kind: S('string', 'auto (default) detects token or wallet. Set token or wallet to insist on one.', ['auto'], { enum: ['auto', 'token', 'wallet'], default: 'auto' }),
      },
      required: ['address'],
      output: {
        grade: S('string', 'Letter grade A (lowest risk) to F (highest risk).', ['A']),
        score: S('integer', 'Score 0 to 100; higher is lower risk.', [92]),
        verdict: S('string', 'Plain label for the grade.', ['low risk']),
        confidence: S('string', 'high, medium or low, from how many core checks could run.', ['high']),
        summary: S('string', 'One-line plain summary.', ['Grade A (92/100, low risk) for this token. No red flags in the checks we could run.']),
        reasons: A('Red flags, worst first.', [['Low liquidity ($30K). Expect big slippage.']]),
        checks: A('Every check with id, label, status (pass, warn, fail, info, unavailable), detail and penalty.', [[{ id: 'mint_authority', status: 'pass' }]]),
        unavailable_checks: A('Ids of checks that could not run.', [['sell_simulation', 'lp_locked']]),
        market: O('Price and liquidity at call time from DexScreener, or null.', [{ price_usd: 0.52, liquidity_usd: 2400000 }]),
        disclaimer: S('string', 'Risk-signal disclaimer.', ['Risk signal only. Not financial advice...']),
        verdict_id: S(['string', 'null'], 'Id of the logged verdict, used for the public track record.', ['vd_1a2b3c']),
      },
      requiredOut: ['grade', 'score', 'verdict', 'reasons', 'checks', 'disclaimer'],
    }),
    def({
      name: 'verify_asset', title: 'Due diligence on a property, stock or crypto token in one call', key: 'verifyAsset',
      text: 'Universal due-diligence check. Send one target and get one verdict envelope (clear, caution, high_risk or insufficient_data) with plain flags, a breakdown by section, sources and anything that could not be checked. The type is detected from the target, or set it. Property (US street address, or a 5-digit ZIP): normalized address and geography, FEMA flood zone, all-hazard risk and CAL FIRE zone, estimated insurance cost, Census new-home permit activity for the county and city, FHFA and Census price and rent trends for the ZIP, ZIP demographics. Stock (US ticker): delayed quote, SEC company profile with recent 8-K red-flag events and late-filing notices, annual financials, insider Form 4 buys and sales, estimated next earnings date. Crypto (token mint or contract address plus chain): the full token_verdict risk grade and checks. Sections run in parallel and a slow or failing source is reported under missing instead of failing the call. Cheaper than calling the underlying tools one by one. A risk signal, not advice. Also payable per call with x402 at /x402/verify. Do not use it for addresses outside the US, for companies that do not file with the SEC, or when you only need one fact: the single tools are cheaper for that.',
      input: {
        target: S('string', 'What to check: a full US street address (house number, street, city, state or ZIP), a 5-digit US ZIP, a US stock ticker such as AAPL, or a crypto token or wallet address (Solana base58 or EVM 0x).', ['233 S Wacker Dr, Chicago, IL 60606', 'AAPL', 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'], { minLength: 1, maxLength: 200 }),
        type: S('string', 'property, stock or crypto. Leave out or send auto to detect it from the target.', ['auto'], { enum: ['auto', 'property', 'stock', 'crypto'], default: 'auto' }),
        chain: S('string', 'Crypto only: solana (default for base58), ethereum (default for 0x), base, bsc, arbitrum or polygon.', ['solana'], { enum: ['solana', 'ethereum', 'base', 'bsc', 'arbitrum', 'polygon'] }),
      },
      required: ['target'],
      output: {
        type: S('string', 'property, stock or crypto: what was checked.', ['property']),
        subject: O('The normalized subject: matched address and geography, company name and CIK, or token and chain.', [{ type: 'property', matched_address: '233 S WACKER DR, CHICAGO, IL, 60606' }]),
        verdict: O('level (clear, caution, high_risk or insufficient_data), a one-line summary, flags (id, severity high, warn or info, section, message), sections_checked and sections_total. Crypto adds grade and score.', [{ level: 'caution', summary: 'Property check ...', flags: [{ id: 'flood_sfha', severity: 'high', section: 'address', message: 'In a FEMA Special Flood Hazard Area (zone AE)...' }] }]),
        sections: O('Results by section, each with status ok, unavailable or skipped. Property: address, hazards, insurance, building_permits, market_trends, area_demographics. Stock: quote, company, financials, insider_activity, earnings. Crypto: token_verdict.', [{ hazards: { status: 'ok' } }]),
        sources: A('Data sources that answered.', [['US Census Geocoder', 'FEMA National Risk Index']]),
        missing: A('Sections that could not be checked, each with a reason.', [[{ section: 'insurance', reason: 'Upstream timed out.' }]]),
        notes: A('Caveats, such as what the data does not cover.', [['Hazard ratings describe the census tract, not the parcel.']]),
        disclaimer: S('string', 'Screening-signal disclaimer.', ['Automated checks of public data...']),
      },
      requiredOut: ['type', 'subject', 'verdict', 'sections', 'sources', 'missing', 'disclaimer'],
    }),
  ];
}

export const DATA_TOOL_EXAMPLES = {
  insider_trades: { arguments: { ticker: 'NVDA', limit: 10 }, note: 'Leave ticker out with buys_only true for market-wide insider buying.' },
  earnings_calendar: { arguments: { tickers: 'AAPL,MSFT' }, note: 'The next date is an estimate from last year, not a confirmed date.' },
  building_permits: { arguments: { cbsa: '40900' }, note: 'Or county_fips 06061, or city Austin with state TX.' },
  zip_housing_trends: { arguments: { zip: '95603' }, note: 'FHFA price index plus Census value and rent trends.' },
  page_read: { arguments: { url: 'https://www.sec.gov/about' }, note: 'Use web_read when you also need the links.' },
  token_verdict: { arguments: { address: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', chain: 'solana' }, note: 'A risk signal, not advice. Also payable per call with x402 at /x402/token-verdict.' },
  crypto_quote: { arguments: { symbols: 'BTC,ETH,SOL' }, note: 'One charge covers up to 10 coins.' },
  company_financials: { arguments: { ticker: 'AAPL', period: 'annual', limit: 4 }, note: 'Use period quarterly for 3-month results.' },
  sec_search: { arguments: { query: '"data center" capacity', forms: '10-K', from: '2026-01-01' }, note: 'Then open document_url with web_read.' },
  economic_indicator: { arguments: { indicator: 'mortgage_30y', observations: 8 }, note: 'Try cpi, unemployment, treasury_10y or fed_funds.' },
  fx_rate: { arguments: { base: 'USD', symbols: 'EUR,JPY', amount: 100 }, note: 'Add date for a historical rate.' },
  weather_forecast: { arguments: { address: '233 S Wacker Dr, Chicago, IL 60606', periods: 4 }, note: 'US only. lat and lon work too.' },
  flood_zone: { arguments: { address: '233 S Wacker Dr, Chicago, IL 60606' }, note: 'Cheaper than property_lookup when you only need flood.' },
  fire_zone: { arguments: { address: '5555 Skyway, Paradise, CA 95969' }, note: 'Adds the CAL FIRE zone for California addresses.' },
  property_risk: { arguments: { address: '233 S Wacker Dr, Chicago, IL 60606' }, note: 'Tract-level ratings for 18 hazards plus flood zone.' },
  insurance_estimate: { arguments: { address: '233 S Wacker Dr, Chicago, IL 60606' }, note: 'An estimate with a range and sources, never a quote.' },
  verify_asset: { arguments: { target: '233 S Wacker Dr, Chicago, IL 60606' }, note: 'Also takes a ticker (AAPL) or a token address with chain. One verdict, flags and a section breakdown for 50 credits.' },
  area_demographics: { arguments: { zip: '95603' }, note: 'Or county_fips 06061, or state CA.' },
};

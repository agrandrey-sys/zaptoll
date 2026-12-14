// Real ZapToll outputs captured from production on 2026-12-14 and trimmed for display. Not live data.
export const SAMPLES = {
  "captured": "2026-12-14",
  "stock": {
    "quotes": [
      {
        "symbol": "NVDA",
        "name": "NVIDIA Corporation",
        "price": 123.62,
        "change_pct": -3.07,
        "day_high": 129.67,
        "day_low": 123.54,
        "volume": 210064434,
        "market_time": "2026-12-14T21:00:00.000Z"
      },
      {
        "symbol": "AAPL",
        "name": "Apple Inc.",
        "price": 332.67,
        "change_pct": -1.77,
        "day_high": 340.46,
        "day_low": 331.28,
        "volume": 46435656,
        "market_time": "2026-12-14T21:00:01.000Z"
      },
      {
        "symbol": "MSFT",
        "name": "Microsoft Corporation",
        "price": 428.19,
        "change_pct": -2.66,
        "day_high": 443.05,
        "day_low": 427.98,
        "volume": 25730043,
        "market_time": "2026-12-14T21:00:01.000Z"
      }
    ],
    "as_of": "2026-12-14T22:26:49.963Z",
    "credits_charged": 3
  },
  "records": {
    "provider": "sec_edgar",
    "matches": [
      {
        "name": "NVIDIA CORP",
        "entity_id": "0001045810",
        "jurisdiction": "DE",
        "addresses": [
          {
            "kind": "business",
            "lines": [
              "2788 SAN TOMAS EXPRESSWAY",
              "SANTA CLARA, CA, 95051"
            ]
          }
        ],
        "industry": {
          "sic": "3674",
          "sic_description": "Semiconductors & Related Devices"
        },
        "filings": [
          {
            "form": "4",
            "filed_at": "2026-12-11",
            "accession": "0001243821-26-000011",
            "description": "FORM 4",
            "url": "https://www.sec.gov/Archives/edgar/data/1045810/000124382126000011/xslF345X06/wk-form4_1797026742.xml"
          },
          {
            "form": "4",
            "filed_at": "2026-12-11",
            "accession": "0001588670-26-000018",
            "description": "FORM 4",
            "url": "https://www.sec.gov/Archives/edgar/data/1045810/000158867026000018/xslF345X06/wk-form4_1797026684.xml"
          }
        ],
        "…": "more filings, mailing address, identifiers"
      }
    ],
    "credits_charged": 10
  },
  "searchStock": {
    "query": "NVIDIA quarterly results revenue",
    "provider": "tavily",
    "results": [
      {
        "title": "NVIDIA",
        "url": "https://tavily.com/knowledge/company/TXRhn2TKUD7t",
        "snippet": "NVIDIA www.nvidia.com Legal name: NVIDIA Corporation Industry: Computer Hardware Manufacturing Headquarters: Santa Clara, CA, United States LinkedIn:…"
      },
      {
        "title": "Nvidia Quarterly Results: Revenue Doubles To $96.2 Billion, Net Profit Rises 126% On AI Bo…",
        "url": "https://www.kotakneo.com/news/stocks/nvidia-earnings-revenue-jumps-106-percent-to-96-2-billion-on-ai-demand",
        "snippet": "Nvidia Earnings: Revenue Doubles To $96.2 Billion, Beats Wall Street Estimates - By Vishwa Ved - Posted: 27 Aug 2026, 11:24 AM IST - 2 Min. Read Add P…"
      },
      {
        "title": "Nvidia’s quarterly revenue more than doubles to $115.8bn, with its finance chief as interi…",
        "url": "https://www.linkedin.com/posts/lpgp-connect_nvidias-quarterly-revenue-more-than-doubles-activity-7528834597367848960-9QfN",
        "snippet": "Nvidia reported revenue of $115.8bn for the quarter ended 25 October 2026, up 103% from a year ago, in results that came with commentary from Colette…"
      }
    ],
    "result_count": 3,
    "credits_charged": 10
  },
  "propChicago": {
    "query": "233 S Wacker Dr, Chicago, IL 60606",
    "matched_address": "233 S WACKER DR, CHICAGO, IL, 60606",
    "location": {
      "lat": 41.87892,
      "lon": -87.636602
    },
    "geography": {
      "state": "IL",
      "state_fips": "17",
      "county": "Cook County",
      "county_fips": "17031",
      "place": "Chicago city",
      "census_tract": "17031839100",
      "tract": "839100",
      "census_block": "170318391002008",
      "congressional_district": "7"
    },
    "flood": {
      "zone": "X",
      "zone_subtype": "AREA OF MINIMAL FLOOD HAZARD",
      "special_flood_hazard_area": false,
      "base_flood_elevation_ft": null,
      "firm_id": "17031C",
      "source": "FEMA National Flood Hazard Layer"
    },
    "neighborhood": {
      "scope": "census_tract",
      "source": "US Census Bureau ACS 2024 5-year estimates",
      "median_home_value_usd": 423300,
      "median_gross_rent_usd": 2481,
      "median_household_income_usd": 132361,
      "median_year_built": 2005,
      "population": 8355,
      "housing_units": 5544,
      "owner_occupied_pct": 23.4,
      "vacancy_pct": 13.4
    },
    "as_of": "2026-12-14T22:26:56.309Z",
    "credits_charged": 50
  },
  "propAtlanta": {
    "query": "600 Peachtree St NE, Atlanta, GA 30308",
    "matched_address": "600 PEACHTREE ST, ATLANTA, GA, 30308",
    "location": {
      "lat": 33.771235,
      "lon": -84.385071
    },
    "geography": {
      "state": "GA",
      "state_fips": "13",
      "county": "Fulton County",
      "county_fips": "13121",
      "place": "Atlanta city",
      "census_tract": "13121001902",
      "tract": "001902",
      "census_block": "131210019022003",
      "congressional_district": "5"
    },
    "flood": {
      "zone": "X",
      "zone_subtype": "AREA OF MINIMAL FLOOD HAZARD",
      "special_flood_hazard_area": false,
      "base_flood_elevation_ft": null,
      "firm_id": "13121C",
      "source": "FEMA National Flood Hazard Layer"
    },
    "neighborhood": {
      "scope": "census_tract",
      "source": "US Census Bureau ACS 2024 5-year estimates",
      "median_home_value_usd": 325100,
      "median_gross_rent_usd": 2002,
      "median_household_income_usd": 85152,
      "median_year_built": 2002,
      "population": 1842,
      "housing_units": 1816,
      "owner_occupied_pct": 57.4,
      "vacancy_pct": 18.3
    },
    "as_of": "2026-12-14T22:26:59.908Z",
    "credits_charged": 50
  },
  "searchProp": {
    "query": "Willis Tower 233 S Wacker Dr Chicago building facts",
    "provider": "tavily",
    "results": [
      {
        "title": "Point of Interest: The Willis Tower: History, Facts, Views & More",
        "url": "https://360chicago.com/articles/willis-tower",
        "snippet": "Willis Tower (Sears Tower) Chicago: History, Facts, Views & More ## Willis Tower At a Glance - Location: 233 S Wacker Dr, Chicago, IL 60606 (Willis To…"
      },
      {
        "title": "Willis Tower | History, Height, Skydeck, Food Hall, Chicago, & Facts | Britannica",
        "url": "https://www.britannica.com/place/Willis-Tower",
        "snippet": "Willis Tower The Willis Tower, formerly known as the Sears Tower, is located at 233 South Wacker Drive in Chicago, Illinois. Built for Sears, Roebuck…"
      },
      {
        "title": "Willis Tower - 233 South Wacker Drive, Chicago, IL 60606",
        "url": "https://www.propertyshark.com/cre/commercial-property/us/il/chicago/willis-tower",
        "snippet": "Willis Tower ## 233 South Wacker Drive, Chicago, IL 60606 ### Building Details - For Lease Price on request - Property Type Office - General Office -…"
      }
    ],
    "result_count": 3,
    "credits_charged": 10
  },
  "pdf": {
    "url": "https://www.sec.gov/files/formd.pdf",
    "bytes": 380898,
    "pages": 18,
    "metadata": {
      "title": "Form D",
      "author": "U.S. Securities and Exchange Commission",
      "subject": "Notice of Exempt Offering of Securities"
    },
    "markdown": "### Page 1\n| OMB APPROVAL |\n| - |\n| OMB Number: 3235-0076Expires: July 31, 2027Estimated average burdenhours per response .5 . 0 0 |\n\nSEC1972 (5/17)\n\nPotential persons who are to respond to the collection of information contained in this\nForm are not required to respond unless the Form displays a currently valid OMB control\nnumber.\n\n# FORM D\n\n## Notice of Exempt\nOffering of Securities\n\nSecurities and Exchange Commiss…",
    "truncated": true,
    "credits_charged": 20
  }
};

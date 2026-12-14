import { HttpError } from './errors.js';
import { EdgarProvider } from './edgar.js';

/**
 * Entity providers share this shape:
 *   id: string
 *   lookup({ q, cik, ticker }) -> { matches: EntityRecord[], warnings: string[] }
 *
 * EntityRecord:
 *   provider, entity_id, name, jurisdiction, entity_type, status,
 *   addresses[{ kind, lines[] }], identifiers[{ type, value }],
 *   industry{ sic, sic_description }, filings[{ form, filed_at, accession, description, url }]
 *
 * County parcel / property-record adapters implement lookup() and are
 * registered when PARCEL_PROVIDER_URL is set. v1 reserves the slot.
 */
export class ParcelRecordsProvider {
  constructor({ baseUrl = '', apiKey = '' } = {}) {
    this.id = 'county_parcel';
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
  }

  async lookup() {
    if (!this.baseUrl) {
      throw new HttpError(
        501,
        'provider_not_configured',
        'County parcel records are not configured. Set PARCEL_PROVIDER_URL to plug in an adapter.',
        { refund: false },
      );
    }
    throw new HttpError(
      501,
      'provider_not_implemented',
      'PARCEL_PROVIDER_URL is set, but the county parcel adapter is the extension point for a later release. Implement ParcelRecordsProvider.lookup().',
      { refund: false },
    );
  }
}

export function createProviders({ fetchImpl, userAgent, parcelBaseUrl, parcelApiKey, db = null, sharedCache = false }) {
  return {
    sec_edgar: new EdgarProvider({ fetchImpl, userAgent, db, sharedCache }),
    county_parcel: new ParcelRecordsProvider({ baseUrl: parcelBaseUrl, apiKey: parcelApiKey }),
  };
}

export function providerStatus(providers, parcelBaseUrl) {
  return [
    { id: providers.sec_edgar.id, status: 'ready' },
    {
      id: providers.county_parcel.id,
      status: parcelBaseUrl ? 'configured_unimplemented' : 'not_configured',
    },
  ];
}

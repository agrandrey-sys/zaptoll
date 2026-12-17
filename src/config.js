import { partnerConfigFromEnv } from './partner-tools.js';
import { VERSION } from './version.js';

function intEnv(value, fallback, name) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return n;
}

function boolEnv(value, fallback, name) {
  if (value == null || value === '') return fallback;
  const v = String(value).toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  throw new Error(`${name} must be true or false`);
}

export function loadConfig(env = process.env) {
  return {
    version: VERSION,
    port: intEnv(env.PORT, 8787, 'PORT') || 8787,
    host: env.HOST || '0.0.0.0',
    dbPath: env.ZAPTOLL_DB_PATH || './data/zaptoll.sqlite',
    publicUrl: (env.ZAPTOLL_PUBLIC_URL || '').replace(/\/$/, ''),
    starterCredits: intEnv(env.ZAPTOLL_STARTER_CREDITS, 5000, 'ZAPTOLL_STARTER_CREDITS'),
    sandboxTopup: boolEnv(env.ZAPTOLL_SANDBOX_TOPUP, true, 'ZAPTOLL_SANDBOX_TOPUP'),
    rateLimitPerMin: intEnv(env.ZAPTOLL_RATE_LIMIT_PER_MIN, 60, 'ZAPTOLL_RATE_LIMIT_PER_MIN') || 60,
    keyCreatePerHour: intEnv(env.ZAPTOLL_KEY_CREATE_PER_HOUR, 30, 'ZAPTOLL_KEY_CREATE_PER_HOUR') || 30,
    trustProxy: boolEnv(env.ZAPTOLL_TRUST_PROXY, false, 'ZAPTOLL_TRUST_PROXY'),
    stripeSecretKey: env.STRIPE_SECRET_KEY || '',
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
    stripeSuccessUrl: env.STRIPE_SUCCESS_URL || '',
    stripeCancelUrl: env.STRIPE_CANCEL_URL || '',
    usdcWebhookSecret: env.USDC_WEBHOOK_SECRET || '',
    usdcSolanaAddress: env.USDC_SOLANA_DEPOSIT_ADDRESS || '',
    usdcBaseAddress: env.USDC_BASE_DEPOSIT_ADDRESS || '',
    secUserAgent: env.SEC_USER_AGENT || 'ZapToll Prototype admin@zaptoll.com',
    parcelBaseUrl: env.PARCEL_PROVIDER_URL || '',
    parcelApiKey: env.PARCEL_PROVIDER_API_KEY || '',
    testMode: boolEnv(env.ZAPTOLL_TEST_MODE, false, 'ZAPTOLL_TEST_MODE'),
    partner: partnerConfigFromEnv(env),
  };
}

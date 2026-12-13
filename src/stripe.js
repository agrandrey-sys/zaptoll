import { HttpError } from './errors.js';

export async function createCheckoutSession({
  secretKey,
  amountCents,
  credits,
  keyId,
  successUrl,
  cancelUrl,
  fetchImpl,
}) {
  const params = new URLSearchParams();
  params.set('mode', 'payment');
  params.set('success_url', successUrl);
  params.set('cancel_url', cancelUrl);
  params.set('client_reference_id', keyId);
  params.set('metadata[key_id]', keyId);
  params.set('metadata[credits]', String(credits));
  params.set('line_items[0][quantity]', '1');
  params.set('line_items[0][price_data][currency]', 'usd');
  params.set('line_items[0][price_data][unit_amount]', String(amountCents));
  params.set('line_items[0][price_data][product_data][name]', 'ZapToll credits');
  params.set('line_items[0][price_data][product_data][description]', `${credits} credits at $0.001 each`);

  let response;
  try {
    response = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new HttpError(502, 'upstream_error', `Stripe request failed: ${err.message}`);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.url) {
    const message = payload?.error?.message || 'Stripe did not return a checkout URL.';
    throw new HttpError(502, 'upstream_error', message);
  }
  return { id: payload.id, url: payload.url };
}

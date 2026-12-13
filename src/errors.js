export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    const copy = { ...extra };
    if (Object.prototype.hasOwnProperty.call(copy, 'refund')) {
      this.refund = copy.refund === true;
      delete copy.refund;
    } else {
      this.refund = status >= 500;
    }
    this.extra = copy;
  }
}

export function errorType(status) {
  if (status === 401) return 'authentication_error';
  if (status === 402) return 'payment_required';
  if (status === 429) return 'rate_limit_error';
  if (status === 501) return 'not_configured';
  if (status === 502 || status === 504) return 'upstream_error';
  if (status >= 500) return 'api_error';
  return 'invalid_request';
}

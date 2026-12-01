export class OpenwistError extends Error {
  constructor(message, { status, code, requestId, body } = {}) {
    super(message); this.name = new.target.name; this.status = status; this.code = code; this.requestId = requestId; this.body = body;
  }
}
export class APIConnectionError extends OpenwistError {}
export class APITimeoutError extends APIConnectionError {}
export class APIStatusError extends OpenwistError {}
export class BadRequestError extends APIStatusError {}
export class AuthenticationError extends APIStatusError {}
export class InsufficientCreditError extends APIStatusError {}
export class PermissionDeniedError extends APIStatusError {}
export class NotFoundError extends APIStatusError {}
export class RateLimitError extends APIStatusError { constructor(m, o = {}) { super(m, o); this.retryAfter = o.retryAfter; } }
export class ServerError extends APIStatusError { constructor(m, o = {}) { super(m, o); this.retryAfter = o.retryAfter; } }

export function fromResponse(status, body, headers) {
  const e = body && typeof body === 'object' ? body.error : null;
  let message = '', code;
  if (e && typeof e === 'object') { message = String(e.message || ''); code = e.code || e.type; }
  else if (body && typeof body.detail === 'string') message = body.detail;
  message = message || `The API answered with status ${status}.`;
  const requestId = headers && headers.get('x-request-id') || undefined;
  let retryAfter; const ra = headers && headers.get('retry-after');
  if (ra && !Number.isNaN(Number(ra))) retryAfter = Math.max(0, Number(ra));
  const o = { status, code: code == null ? undefined : String(code), requestId, body };
  if (status === 401) return new AuthenticationError(message, o);
  if (status === 402) return new InsufficientCreditError(message, o);
  if (status === 403) return new PermissionDeniedError(message, o);
  if (status === 404) return new NotFoundError(message, o);
  if (status === 429) return new RateLimitError(message, { ...o, retryAfter });
  if ([400, 409, 413, 422].includes(status)) return new BadRequestError(message, o);
  if (status >= 500) return new ServerError(message, { ...o, retryAfter });
  return new APIStatusError(message, o);
}

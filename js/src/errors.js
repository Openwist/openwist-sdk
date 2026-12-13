/** Typed errors. Every API error carries the status, code, type and message. */

export class OpenwistError extends Error {
  constructor(message, { status, code, type, retryAfter, method, url } = {}) {
    super(message);
    this.name = new.target.name;
    this.message = message;
    this.status = status ?? null;
    this.code = code ?? null;
    this.type = type ?? null;
    this.retryAfter = retryAfter ?? null;
    this.method = method ?? null;
    this.url = url ?? null;
  }

  toString() {
    const bits = [this.message];
    if (this.status) bits.push(`(HTTP ${this.status}${this.code ? ", " + this.code : ""})`);
    return bits.join(" ");
  }
}

/** The API could not be reached (DNS, refused connection, TLS). */
export class APIConnectionError extends OpenwistError {}
/** The API did not answer within the timeout. */
export class APITimeoutError extends APIConnectionError {}
/** The API answered with an error status. Every error below, except connection errors, is one of these. */
export class APIStatusError extends OpenwistError {}
/** 400: the request is malformed. */
export class BadRequestError extends APIStatusError {}
/** 401: the key is missing, mistyped or revoked. */
export class AuthenticationError extends APIStatusError {}
/** No key was given and OPENWIST_API_KEY is not set. */
export class MissingApiKeyError extends AuthenticationError {}
/** 402: the organisation has no credit left. Never retried. */
export class InsufficientCreditError extends APIStatusError {}
/** 403: the organisation is suspended. */
export class PermissionDeniedError extends APIStatusError {}
/** 404: unknown model or route. */
export class NotFoundError extends APIStatusError {}
/** 413: messages or audio are too large. */
export class RequestTooLargeError extends APIStatusError {}
/** 429: a limit was reached; see retryAfter. */
export class RateLimitError extends APIStatusError {}
/** 5xx other than 503. */
export class ServerError extends APIStatusError {}
/** 503: Exa could not answer just now. Retried automatically. */
export class OverloadedError extends ServerError {}

const BY_STATUS = {
  400: BadRequestError, 401: AuthenticationError, 402: InsufficientCreditError, 403: PermissionDeniedError,
  404: NotFoundError, 413: RequestTooLargeError, 429: RateLimitError, 503: OverloadedError,
};

export function errorFor(status, message, code, type, retryAfter, method, url) {
  const Cls = BY_STATUS[status] || (status >= 500 ? ServerError : APIStatusError);
  return new Cls(message, { status, code, type, retryAfter, method, url });
}

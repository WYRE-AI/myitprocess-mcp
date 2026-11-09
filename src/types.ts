/** A single myITprocess API key (one per IT provider account). The upstream host is fixed, so the key is the whole credential. */
export interface MyITprocessCredentials {
  apiKey: string;
}

/** Caller-supplied arguments failed validation. Never reaches myITprocess. */
export class ArgumentError extends Error {}

/** The API key is missing or malformed. Messages never contain the key. */
export class ApiKeyError extends Error {}

/** Any non-2xx, redirect, oversized, malformed, or unreachable upstream response. */
export class VendorApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

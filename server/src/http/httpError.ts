/** An HTTP answer other than 200 that an action can throw (400 validation, 401 no session, 404 not yours / not found, 415, 429). */
export class HttpError extends Error {
  /** `body`: sent as JSON for a non-400 answer (default: an empty body). */
  constructor(readonly status: number, message: string, readonly errors?: Record<string, string[]>, readonly body?: unknown) {
    super(message);
  }
}

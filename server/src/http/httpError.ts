/** An HTTP answer other than 200 that an action can throw (400 validation, 401 no session, 404 not yours / not found, 415, 429). */
export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly errors?: Record<string, string[]>) {
    super(message);
  }
}

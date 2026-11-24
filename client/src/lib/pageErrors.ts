/**
 * An exception that the Blazor page did not catch ended up in the framework's "unhandled error" handler: it was written to the console and the
 * page state stayed as it was (e.g. the spinner kept turning). Pages call this where the original had no try/catch.
 */
export function reportUnhandled(e: unknown): void {
  console.error(e);
}

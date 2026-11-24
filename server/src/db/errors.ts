/** Error types mirroring the .NET/EF/SQL Server exceptions callers can observe. */

/** DbUpdateConcurrencyException: an UPDATE/DELETE affected a different number of rows than expected (usually 0 = row missing). */
export class ConcurrencyError extends Error {
  override name = 'DbUpdateConcurrencyException';
  constructor(message = 'The database operation was expected to affect 1 row(s), but actually affected 0 row(s); data may have been modified or deleted since entities were loaded.') {
    super(message);
  }
}

/** DbUpdateException (also used for SQL Server conversion errors such as smalldatetime overflow). */
export class DbUpdateError extends Error {
  override name = 'DbUpdateException';
}

/** SqlException 8152: String or binary data would be truncated. */
export class DataTruncationError extends DbUpdateError {
  constructor(table: string, column: string, limit: number) {
    super(`String or binary data would be truncated in table '${table}', column '${column}' (max ${limit}). Truncated value.`);
  }
}

/** InvalidOperationException (EF identity-map conflicts and similar). */
export class InvalidOperationError extends Error {
  override name = 'InvalidOperationException';
}

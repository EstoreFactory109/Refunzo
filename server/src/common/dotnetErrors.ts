/** Exception types the importers can raise (callers only ever log them, but the type/message show up in the worker log like in .NET). */
export class ArgumentOutOfRangeError extends Error {
  override name = 'ArgumentOutOfRangeException';
  constructor(message = 'Index was out of range. Must be non-negative and less than the size of the collection. (Parameter \'index\')') { super(message); }
}
export class ArgumentNullError extends Error {
  override name = 'ArgumentNullException';
  constructor(param = 'value') { super(`Value cannot be null. (Parameter '${param}')`); }
}
export class NullReferenceError extends Error {
  override name = 'NullReferenceException';
  constructor() { super('Object reference not set to an instance of an object.'); }
}
export class HttpRequestError extends Error {
  override name = 'HttpRequestException';
}

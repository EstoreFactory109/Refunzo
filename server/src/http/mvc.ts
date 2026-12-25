/**
 * The slice of ASP.NET Core MVC ([ApiController]) behaviour the original API relies on, so the Express handlers can stay thin:
 *   - JSON bodies: Content-Type must be JSON (else 415); an empty body / literal null for a non-nullable parameter is 400; bind errors are 400
 *     `application/problem+json`.
 *   - Simple parameters bind from the route / query string, case-insensitively; an unparsable Guid/int is 400; a missing non-nullable string is 400
 *     (the Server project has <Nullable>enable</Nullable>); a missing int is 0.
 *   - Results: void -> 200 with no body, null -> 204, anything else -> System.Text.Json (web defaults). Files get Content-Disposition: attachment.
 *   - Any other exception -> 500 (the original answers with the /Error page).
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { JsonBindError, bindModel, parseJson, toJson } from './json.js';
import { dotnetTrim } from '../common/dotnetString.js';
import { tryParseGuid } from '../common/guid.js';
export { tryParseGuid };

export { HttpError } from './httpError.js';
import { HttpError } from './httpError.js';

/** Marker for `File(bytes, contentType, fileName)`. */
export class FileResult {
  constructor(readonly data: Buffer, readonly contentType: string, readonly fileName: string) {}
}
/** Marker for `NotFound()` in an [ApiController] (ProblemDetails 404). */
export class NotFoundResult {}
/** Marker for an action that answers 200 with no body (`Ok()` / void). */
export const OK_EMPTY = Symbol('OK_EMPTY');

export interface ActionContext {
  req: Request;
  session: Record<string, string | number | undefined>;
}

/** int.TryParse(s, NumberStyles.Integer, InvariantCulture). */
export function tryParseInt32(raw: string): number | null {
  const t = dotnetTrim(raw);
  if (!/^[+-]?\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= -2147483648 && n <= 2147483647 ? n : null;
}

function badRequest(field: string, message: string): never {
  throw new HttpError(400, 'One or more validation errors occurred.', { [field]: [message] });
}

export function routeGuid(req: Request, name: string): string {
  const v = tryParseGuid(String(req.params[name] ?? ''));
  return v ?? badRequest(name, `The value '${String(req.params[name])}' is not valid.`);
}
export function routeInt(req: Request, name: string): number {
  const v = tryParseInt32(String(req.params[name] ?? ''));
  return v ?? badRequest(name, `The value '${String(req.params[name])}' is not valid.`);
}
export function routeString(req: Request, name: string): string {
  return String(req.params[name]);
}

function queryValue(req: Request, name: string): string | undefined {
  for (const [k, v] of Object.entries(req.query)) {
    if (k.toLowerCase() === name.toLowerCase()) return Array.isArray(v) ? String(v[0]) : typeof v === 'string' ? v : undefined;
  }
  return undefined;
}
/** `string name` query parameter in a nullable-enabled project: missing or empty -> 400 "The name field is required.". */
export function queryRequiredString(req: Request, name: string): string {
  const v = queryValue(req, name);
  if (v === undefined || v === '') return badRequest(name, `The ${name} field is required.`);
  return v;
}
/** `int name` query parameter: missing -> 0, unparsable -> 400. */
export function queryInt(req: Request, name: string): number {
  const v = queryValue(req, name);
  if (v === undefined || v === '') return 0;
  return tryParseInt32(v) ?? badRequest(name, `The value '${v}' is not valid for ${name}.`);
}

export function bodyText(req: Request): string {
  const type = (req.headers['content-type'] ?? '').toString().toLowerCase();
  if (!/^application\/(?:[\w.+-]*\+)?json(?:\s*;.*)?$/.test(type) && !/^text\/json/.test(type)) throw new HttpError(415, 'Unsupported Media Type');
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (buf.length === 0) badRequest('', 'A non-empty request body is required.');
  return buf.toString('utf8').replace(/^﻿/, '');
}

/** [FromBody] of a non-nullable view model. */
export function bodyModel<T>(req: Request, model: string): T {
  const text = bodyText(req);
  let bound: T | null;
  try {
    bound = bindModel<T>(model, parseJson(text));
  } catch (e) {
    if (e instanceof JsonBindError) badRequest(e.path, e.message);
    throw e;
  }
  if (bound === null) badRequest('', 'A non-empty request body is required.');
  return bound;
}
/**
 * A small JSON object body for endpoints that have no view model (fixed endpoints that used to take values from the query string).
 * Keys are matched case-insensitively; `str()` / `int()` give 400 for a missing or wrongly typed field.
 */
export function bodyFields(req: Request): { str(name: string): string; int(name: string): number } {
  const node = JSON.parse(bodyText(req)) as unknown;
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return badRequest('', 'A JSON object is required.');
  const byLower = new Map(Object.entries(node as Record<string, unknown>).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    str(name) {
      const v = byLower.get(name.toLowerCase());
      if (typeof v !== 'string' || v === '') return badRequest(name, `The ${name} field is required.`);
      return v;
    },
    int(name) {
      const v = byLower.get(name.toLowerCase());
      const n = typeof v === 'number' ? v : typeof v === 'string' ? tryParseInt32(v) : null;
      if (n === null || !Number.isInteger(n)) return badRequest(name, `The ${name} field must be a whole number.`);
      return n;
    },
  };
}

/** [FromBody] List<model>. */
export function bodyList<T>(req: Request, model: string): T[] {
  const text = bodyText(req);
  try {
    const node = parseJson(text);
    if (node === null) return badRequest('', 'A non-empty request body is required.');
    if (!Array.isArray(node)) throw new JsonBindError(`The JSON value could not be converted to System.Collections.Generic.List<${model}>.`, '$');
    return node.map((n, i) => {
      const m = bindModel<T>(model, n, `$[${i}]`);
      return m as T;
    });
  } catch (e) {
    if (e instanceof JsonBindError) badRequest(e.path, e.message);
    throw e;
  }
}

/** ContentDisposition header as ASP.NET writes it for FileContentResult: ASCII names are quoted, others use filename*=UTF-8''. */
function contentDisposition(fileName: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(fileName) && !/["\\]/.test(fileName)) return `attachment; filename="${fileName}"`;
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename*=UTF-8''${encoded}`;
}

function send(res: Response, result: unknown): void {
  if (result === OK_EMPTY || result === undefined) { res.status(200).end(); return; }
  if (result === null) { res.status(204).end(); return; }
  if (result instanceof FileResult) {
    res.status(200).set('Content-Type', result.contentType).set('Content-Disposition', contentDisposition(result.fileName)).end(result.data);
    return;
  }
  if (result instanceof NotFoundResult) {
    res.status(404).type('application/problem+json').end(JSON.stringify({ type: 'https://tools.ietf.org/html/rfc9110#section-15.5.5', title: 'Not Found', status: 404 }));
    return;
  }
  res.status(200).set('Content-Type', 'application/json; charset=utf-8').end(toJson(result));
}

/** Wraps an action: errors become 400/415/500 and the return value is written like MVC would. */
export function action(fn: (ctx: ActionContext) => unknown | Promise<unknown>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const session = sessionOf(req);
    Promise.resolve()
      .then(() => fn({ req, session }))
      .then((r) => send(res, r))
      .catch((err: unknown) => {
        if (err instanceof HttpError) {
          res.status(err.status);
          if (err.status === 400) {
            res.type('application/problem+json').end(JSON.stringify({
              type: 'https://tools.ietf.org/html/rfc9110#section-15.5.1', title: err.message, status: 400, errors: err.errors ?? {},
            }));
          } else if (err.body !== undefined) res.json(err.body);
          else res.end();
          return;
        }
        next(err);
      });
  };
}

import { sessionOf } from './session.js';

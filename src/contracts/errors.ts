/**
 * Domain errors shared by all modules. The global error handler in `src/app.ts` turns them into
 * {@link ApiErrorBody} responses with the matching HTTP status, so route handlers can simply throw.
 *
 * Owned by L0, frozen after merge.
 * @module
 */

/** Machine-readable error codes returned by the API. */
export type ApiErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'payload_too_large'
  | 'internal'
  | 'unavailable';

/** Base class: an error with an HTTP status and an {@link ApiErrorCode}. */
export class AppError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 500 | 503,
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** Invalid input (body, query, manifest, archive…). HTTP 400. */
export class ValidationError extends AppError {
  constructor(message: string) {
    super(400, 'bad_request', message);
  }
}

/** Missing or wrong token / session. HTTP 401. */
export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, 'unauthorized', message);
  }
}

/** The referenced entity does not exist. HTTP 404. */
export class NotFoundError extends AppError {
  constructor(message: string) {
    super(404, 'not_found', message);
  }
}

/** The entity already exists (slug taken, build hash already deployed…). HTTP 409. */
export class ConflictError extends AppError {
  constructor(message: string) {
    super(409, 'conflict', message);
  }
}

/** Body, batch or archive larger than allowed. HTTP 413. */
export class PayloadTooLargeError extends AppError {
  constructor(message: string) {
    super(413, 'payload_too_large', message);
  }
}

/** A dependency is down or disabled (e.g. the Discord bot, to publish a poll). HTTP 503. */
export class ServiceUnavailableError extends AppError {
  constructor(message: string) {
    super(503, 'unavailable', message);
  }
}

/** JSON body of every API error response. */
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
  };
}

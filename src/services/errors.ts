/**
 * One error type for everything the services can refuse.
 *
 * `code` is a stable, machine-readable name (clients and agents branch on it).
 * `status` is the HTTP status the REST layer should use.
 * `message` is written for a person and is safe to show.
 * `details` carries structured extras (which field, which allergen, ...).
 */
export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: string, status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(code, 400, message, details);
export const unauthorized = (message = "Sign in or send a valid bearer token.", code = "UNAUTHENTICATED") =>
  new AppError(code, 401, message);
export const forbidden = (code: string, message: string) => new AppError(code, 403, message);
export const notFound = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(code, 404, message, details);
export const conflict = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(code, 409, message, details);
export const tooManyRequests = (retryAfterSeconds: number) =>
  new AppError("RATE_LIMITED", 429, `Too many requests. Try again in ${retryAfterSeconds} seconds.`, {
    retry_after_seconds: retryAfterSeconds,
  });

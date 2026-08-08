/**
 * Error type carrying the HTTP status and machine-readable code that the
 * frontend error-handling table (handoff section 6.3) keys off.
 */
export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }

  static badRequest(message = 'Invalid request', details) {
    return new ApiError(400, 'bad_request', message, details);
  }

  static unauthorized(message = 'Authentication required') {
    return new ApiError(401, 'unauthorized', message);
  }

  static forbidden(message = 'Forbidden', code = 'forbidden') {
    return new ApiError(403, code, message);
  }

  static notFound(message = 'Not found') {
    return new ApiError(404, 'not_found', message);
  }

  static conflict(message = 'Conflict', code = 'conflict') {
    return new ApiError(409, code, message);
  }

  static unprocessable(message = 'Unprocessable entity', details) {
    return new ApiError(422, 'unprocessable_entity', message, details);
  }

  static tooManyRequests(message = 'Too many requests', details) {
    return new ApiError(429, 'rate_limited', message, details);
  }

  static internal(message = 'Internal server error') {
    return new ApiError(500, 'internal_error', message);
  }
}

export default ApiError;

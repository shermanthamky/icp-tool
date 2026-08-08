import config from '../config.js';
import { ApiError } from '../lib/errors.js';

export function notFoundHandler(req, res, next) {
  if (req.path.startsWith('/v1') || req.path.startsWith('/api')) {
    next(ApiError.notFound(`No route for ${req.method} ${req.path}`));
    return;
  }
  next();
}

// eslint-disable-next-line no-unused-vars -- Express identifies error handlers by arity.
export function errorHandler(error, req, res, next) {
  const status = error instanceof ApiError ? error.status : 500;
  const code = error instanceof ApiError ? error.code : 'internal_error';
  const message =
    status === 500 && !config.isTest ? 'Internal server error' : error.message ?? 'Request failed';

  if (status >= 500) {
    console.error(`[convert] ${req.method} ${req.originalUrl}`, error);
  }

  const body = { error: { code, message } };
  if (error.details) body.error.details = error.details;
  res.status(status).json(body);
}

export default errorHandler;

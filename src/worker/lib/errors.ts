export class AppError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 413 | 503, public code: string, message: string, public details?: unknown) { super(message); }
}

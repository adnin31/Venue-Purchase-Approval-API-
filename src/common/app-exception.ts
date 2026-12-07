import { HttpException } from '@nestjs/common';

/** HttpException with a stable machine-readable `code`. Rendered by AllExceptionsFilter. */
export class AppException extends HttpException {
  constructor(status: number, readonly code: string, message: string) {
    super({ statusCode: status, code, message }, status);
  }
}

export const notFound = (what = 'Resource') => new AppException(404, 'NOT_FOUND', `${what} not found`);
export const forbidden = (message: string) => new AppException(403, 'FORBIDDEN', message);

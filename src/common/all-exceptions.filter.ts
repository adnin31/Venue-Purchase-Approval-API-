import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Response } from 'express';
import { AppException } from './app-exception';

const DEFAULT_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
};

/** Every error leaves as { statusCode, code, message }. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const { statusCode, code, message } = this.toBody(exception);
    res.status(statusCode).json({ statusCode, code, message });
  }

  private toBody(e: unknown): { statusCode: number; code: string; message: string } {
    if (e instanceof AppException) {
      return { statusCode: e.getStatus(), code: e.code, message: e.message };
    }
    if (e instanceof HttpException) {
      const status = e.getStatus();
      const resp = e.getResponse();
      const raw = typeof resp === 'object' && resp && 'message' in resp ? (resp as any).message : e.message;
      return {
        statusCode: status,
        code: DEFAULT_CODES[status] ?? 'ERROR',
        message: Array.isArray(raw) ? raw.join('; ') : String(raw),
      };
    }
    // Malformed JSON from body-parser
    if (typeof e === 'object' && e && (e as any).type === 'entity.parse.failed') {
      return { statusCode: 400, code: 'BAD_REQUEST', message: 'Malformed JSON body' };
    }
    // DB constraint fired: a business rule slipped past the service. Never a 500.
    const pgCode = typeof e === 'object' && e ? (e as any).code : undefined;
    if (pgCode === '23505' || pgCode === '23514' || pgCode === '23503') {
      this.logger.warn(`constraint violation ${pgCode}: ${(e as any).constraint ?? ''}`);
      return { statusCode: 409, code: 'CONSTRAINT_VIOLATION', message: 'Request conflicts with current state' };
    }
    this.logger.error(e instanceof Error ? e.stack : String(e));
    return { statusCode: 500, code: 'INTERNAL_ERROR', message: 'Internal server error' };
  }
}

import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();

    if (!(exception instanceof HttpException)) {
      response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Internal server error',
        },
      });
      return;
    }

    const status = exception.getStatus();
    const exceptionResponse = exception.getResponse();
    const body =
      typeof exceptionResponse === 'object' && exceptionResponse !== null
        ? exceptionResponse
        : undefined;
    const responseBody = body as
      | { code?: unknown; message?: unknown; details?: unknown }
      | undefined;
    const validationMessages = Array.isArray(responseBody?.message)
      ? responseBody.message
      : undefined;
    const message =
      typeof responseBody?.message === 'string'
        ? responseBody.message
        : typeof exceptionResponse === 'string'
          ? exceptionResponse
          : validationMessages
            ? 'Validation failed'
            : exception.message;
    const code =
      typeof responseBody?.code === 'string'
        ? responseBody.code
        : (HttpStatus[status] ?? 'HTTP_ERROR');
    const details =
      responseBody?.details !== undefined
        ? responseBody.details
        : validationMessages;

    response.status(status).json({
      error: {
        code,
        message,
        ...(details !== undefined ? { details } : {}),
      },
    });
  }
}

import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';

@Injectable()
export class AdminApiKeyGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const providedKey = request.headers['x-api-key'];
    const expectedKey = this.configService.getOrThrow<string>('ADMIN_API_KEY');

    if (typeof providedKey !== 'string' || providedKey !== expectedKey) {
      throw new UnauthorizedException({
        code: 'INVALID_API_KEY',
        message: 'A valid admin API key is required',
      });
    }

    return true;
  }
}

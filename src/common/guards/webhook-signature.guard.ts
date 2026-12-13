import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { computeProviderMd5Sign } from '../../integrations/provider/provider.client';

interface RequestWithRawBody extends Request {
  rawBody?: Buffer;
}

export function verifyProviderWebhookSignature(
  payload: Record<string, unknown>,
  secret: string,
): boolean {
  const providedSignature = payload.sign;
  if (typeof providedSignature !== 'string') {
    return false;
  }
  const expectedSignature = computeProviderMd5Sign(payload, secret);
  return safeHexEqual(providedSignature, expectedSignature);
}

export function verifyMarketplaceWebhookSignature(
  rawBody: Buffer | string,
  providedSignature: string,
  secret: string,
): boolean {
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody);
  const expectedSignature = createHmac('sha256', secret)
    .update(body)
    .digest('hex');
  return safeHexEqual(providedSignature, expectedSignature);
}

function safeHexEqual(provided: string, expected: string): boolean {
  if (provided.length !== expected.length || !/^[a-f\d]+$/i.test(provided)) {
    return false;
  }
  return timingSafeEqual(
    Buffer.from(provided, 'hex'),
    Buffer.from(expected, 'hex'),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RequestWithRawBody>();
    const path = request.path;

    if (path.endsWith('/provider')) {
      const payload = request.body;
      if (
        isRecord(payload) &&
        verifyProviderWebhookSignature(
          payload,
          this.configService.getOrThrow<string>('PROVIDER_WEBHOOK_SECRET'),
        )
      ) {
        return true;
      }
    } else if (path.endsWith('/shopee') || path.endsWith('/lazada')) {
      const providedSignature = request.headers['x-signature'];
      const source = path.endsWith('/shopee') ? 'SHOPEE' : 'LAZADA';
      const secretName =
        source === 'SHOPEE' ? 'SHOPEE_WEBHOOK_SECRET' : 'LAZADA_WEBHOOK_SECRET';
      const rawBody =
        request.rawBody ?? Buffer.from(JSON.stringify(request.body ?? {}));

      if (
        typeof providedSignature === 'string' &&
        verifyMarketplaceWebhookSignature(
          rawBody,
          providedSignature,
          this.configService.getOrThrow<string>(secretName),
        )
      ) {
        return true;
      }
    }

    throw new UnauthorizedException({
      code: 'INVALID_WEBHOOK_SIGNATURE',
      message: 'Webhook signature is invalid',
    });
  }
}

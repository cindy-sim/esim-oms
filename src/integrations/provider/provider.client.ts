import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

interface ProviderEnvelope {
  code: string;
  msg?: string;
  data?: unknown;
}

export interface CreateProviderOrderParams {
  productCode: string;
  channelOrderNo: string;
  idempotencyKey: string;
}

export interface CreateProviderOrderResult {
  providerOrderNo: string;
}

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export function computeProviderMd5Sign(
  payload: Record<string, unknown>,
  secret: string,
): string {
  const entries: Array<{ key: string; value: unknown }> = [];
  flattenPayload(payload, '', entries, true);

  const joined = entries
    .map(({ key, value }) => ({ text: `${key}${String(value)}` }))
    .sort((left, right) =>
      left.text < right.text ? -1 : left.text > right.text ? 1 : 0,
    )
    .map(({ text }) => text)
    .join('');

  return createHash('md5')
    .update(`${secret}${joined}${secret}`, 'utf8')
    .digest('hex');
}

function flattenPayload(
  value: unknown,
  path: string,
  entries: Array<{ key: string; value: unknown }>,
  root = false,
): void {
  if (value === null || value === undefined || value === '') {
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      flattenPayload(item, path ? `${path}.${index}` : `${index}`, entries),
    );
    return;
  }

  if (typeof value === 'object') {
    for (const [key, nestedValue] of Object.entries(value)) {
      if (root && key === 'sign') {
        continue;
      }
      flattenPayload(nestedValue, path ? `${path}.${key}` : key, entries);
    }
    return;
  }

  if (path) {
    entries.push({ key: path, value });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

@Injectable()
export class ProviderClient {
  private accessToken: string | null = null;
  private tokenExpiresAt = 0;
  private tokenRequest: Promise<string> | null = null;

  constructor(private readonly configService: ConfigService) {}

  async createOrder(
    params: CreateProviderOrderParams,
  ): Promise<CreateProviderOrderResult> {
    const mode = this.configService.getOrThrow<'stub' | 'live'>(
      'PROVIDER_API_MODE',
    );
    if (mode === 'stub') {
      return { providerOrderNo: `PROV-${params.channelOrderNo}` };
    }

    let token = await this.getAccessToken();
    let response = await this.post('/eSIMApi/v2/order/create', params, token);

    if (response.code === '2003') {
      this.accessToken = null;
      this.tokenExpiresAt = 0;
      token = await this.getAccessToken();
      response = await this.post('/eSIMApi/v2/order/create', params, token);
    }

    if (response.code !== '0000') {
      throw new Error(
        `Provider order creation failed (${response.code}): ${response.msg ?? 'unknown provider error'}`,
      );
    }

    const data = isRecord(response.data) ? response.data : undefined;
    if (typeof data?.orderNo !== 'string' || data.orderNo.length === 0) {
      throw new Error('Provider order response is missing data.orderNo');
    }
    return { providerOrderNo: data.orderNo };
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiresAt) {
      return this.accessToken;
    }

    if (!this.tokenRequest) {
      this.tokenRequest = this.fetchAccessToken();
    }

    try {
      return await this.tokenRequest;
    } finally {
      this.tokenRequest = null;
    }
  }

  private async fetchAccessToken(): Promise<string> {
    const response = await this.post('/oauth/token', {
      accountId: this.configService.getOrThrow<string>('PROVIDER_CLIENT_ID'),
      secret: this.configService.getOrThrow<string>('PROVIDER_CLIENT_SECRET'),
    });

    if (response.code !== '0000') {
      throw new Error(
        `Provider authentication failed (${response.code}): ${response.msg ?? 'unknown provider error'}`,
      );
    }

    const data = isRecord(response.data) ? response.data : undefined;
    if (
      typeof data?.accessToken !== 'string' ||
      data.accessToken.length === 0
    ) {
      throw new Error(
        'Provider authentication response is missing accessToken',
      );
    }

    const expiresMs =
      typeof data.expires === 'number' && data.expires > 0
        ? Math.min(data.expires * 1000, TOKEN_TTL_MS)
        : TOKEN_TTL_MS;
    this.accessToken = data.accessToken;
    this.tokenExpiresAt = Date.now() + expiresMs;
    return data.accessToken;
  }

  private async post(
    path: string,
    body: object,
    token?: string,
  ): Promise<ProviderEnvelope> {
    const baseUrl = this.configService
      .getOrThrow<string>('PROVIDER_BASE_URL')
      .replace(/\/+$/, '');
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });

    let responseBody: unknown;
    try {
      responseBody = await response.json();
    } catch (error) {
      throw new Error(`Provider returned invalid JSON for ${path}`, {
        cause: error,
      });
    }

    if (
      !isRecord(responseBody) ||
      (typeof responseBody.code !== 'string' &&
        typeof responseBody.code !== 'number')
    ) {
      throw new Error(`Provider returned an invalid response for ${path}`);
    }

    const envelope: ProviderEnvelope = {
      code: String(responseBody.code),
      msg: typeof responseBody.msg === 'string' ? responseBody.msg : undefined,
      data: responseBody.data,
    };

    if (!response.ok && envelope.code !== '2003') {
      throw new Error(
        `Provider request failed with HTTP ${response.status} for ${path}`,
      );
    }
    return envelope;
  }
}

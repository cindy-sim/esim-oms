import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Channel, Prisma } from '@prisma/client';
import { WebhookSignatureGuard } from '../../common/guards/webhook-signature.guard';
import { PrismaService } from '../../common/prisma/prisma.service';
import { OrdersService } from './orders.service';
import { ProviderWebhookService } from './provider-webhook.service';

interface MarketplaceItem {
  listingVariationId?: string;
  externalSkuId?: string;
  quantity: number;
}

@Controller('api/webhooks')
export class WebhooksController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ordersService: OrdersService,
    private readonly providerWebhookService: ProviderWebhookService,
  ) {}

  @Post('provider')
  @HttpCode(200)
  @UseGuards(WebhookSignatureGuard)
  providerWebhook(@Body() payload: Record<string, unknown>) {
    return this.providerWebhookService.handleProviderWebhook(payload);
  }

  @Post('shopee')
  @HttpCode(200)
  @UseGuards(WebhookSignatureGuard)
  async shopeeWebhook(@Body() payload: Record<string, unknown>) {
    return this.handleMarketplaceWebhook(payload, Channel.SHOPEE_MY);
  }

  @Post('lazada')
  @HttpCode(200)
  @UseGuards(WebhookSignatureGuard)
  async lazadaWebhook(@Body() payload: Record<string, unknown>) {
    return this.handleMarketplaceWebhook(payload, Channel.LAZADA_MY);
  }

  private async handleMarketplaceWebhook(
    payload: Record<string, unknown>,
    channel: Channel,
  ): Promise<{ acknowledged: true }> {
    const data = isRecord(payload.data) ? payload.data : payload;
    const externalOrderId = firstString(data, [
      'externalOrderId',
      'external_order_id',
      'orderId',
      'order_id',
      'ordersn',
      'order_sn',
    ]);
    if (!externalOrderId) {
      throw new BadRequestException(
        'Marketplace webhook is missing an external order ID',
      );
    }

    const rawItems =
      firstArray(data, ['items', 'item_list', 'order_items']) ??
      firstArray(payload, ['items', 'item_list', 'order_items']);
    if (!rawItems || rawItems.length === 0) {
      throw new BadRequestException(
        'Marketplace webhook is missing order items',
      );
    }
    const items = rawItems.map((rawItem) =>
      mapMarketplaceItem(rawItem, channel),
    );

    const eventId = getMarketplaceEventId(payload);
    let event: { id: string };
    try {
      event = await this.prisma.webhookEvent.create({
        data: {
          source: channel,
          eventId,
          eventType:
            firstString(payload, ['eventType', 'event_type', 'type']) ??
            'ORDER_CREATED',
          payload: JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        return { acknowledged: true };
      }
      throw error;
    }

    try {
      await this.ordersService.ingestOrder({
        channel,
        externalOrderId,
        buyerName: firstString(data, ['buyerName', 'buyer_name']),
        buyerEmail: firstString(data, ['buyerEmail', 'buyer_email']),
        items,
      });
    } catch (error) {
      await this.prisma.webhookEvent.delete({ where: { id: event.id } });
      throw error;
    }
    await this.prisma.webhookEvent.update({
      where: { id: event.id },
      data: { processedAt: new Date() },
    });

    return { acknowledged: true };
  }
}

function mapMarketplaceItem(value: unknown, channel: Channel): MarketplaceItem {
  if (!isRecord(value)) {
    throw new BadRequestException(
      `${channel} webhook contains an invalid order item`,
    );
  }

  const listingVariationId = firstString(value, ['listingVariationId']);
  const externalSkuId = listingVariationId
    ? undefined
    : firstString(value, [
        'externalSkuId',
        'model_id',
        'modelId',
        'sku_id',
        'SkuId',
      ]);
  const rawQuantity =
    value.quantity ??
    value.model_quantity_purchased ??
    value.item_count ??
    value.quantity_purchased;
  const quantity =
    typeof rawQuantity === 'number'
      ? rawQuantity
      : typeof rawQuantity === 'string'
        ? Number(rawQuantity)
        : Number.NaN;

  if (
    (!listingVariationId && !externalSkuId) ||
    !Number.isInteger(quantity) ||
    quantity < 1
  ) {
    throw new BadRequestException(
      `${channel} webhook item requires one variation identifier and a positive integer quantity`,
    );
  }

  return {
    ...(listingVariationId ? { listingVariationId } : { externalSkuId }),
    quantity,
  };
}

function firstString(
  value: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.length > 0) {
      return candidate;
    }
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return String(candidate);
    }
  }
  return undefined;
}

function firstArray(
  value: Record<string, unknown>,
  keys: string[],
): unknown[] | undefined {
  for (const key of keys) {
    if (Array.isArray(value[key])) {
      return value[key];
    }
  }
  return undefined;
}

function getMarketplaceEventId(payload: Record<string, unknown>): string {
  const eventId = firstString(payload, ['eventId', 'event_id', 'id']);
  if (eventId) {
    return eventId;
  }
  const eventPayload = { ...payload };
  delete eventPayload.signature;
  delete eventPayload.sign;
  return createHash('sha256')
    .update(JSON.stringify(eventPayload))
    .digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUniqueConstraintError(
  error: unknown,
): error is Prisma.PrismaClientKnownRequestError {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

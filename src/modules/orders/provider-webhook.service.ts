import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { EsimUnitStatus, OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { DeliveryService } from './delivery.service';

type ProviderWebhookPayload = Record<string, unknown>;

const SUCCESS_ACK = { code: '0000', msg: 'success' } as const;

@Injectable()
export class ProviderWebhookService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly deliveryService: DeliveryService,
  ) {}

  async handleProviderWebhook(
    payload: ProviderWebhookPayload,
  ): Promise<typeof SUCCESS_ACK> {
    const data = isRecord(payload.data) ? payload.data : {};
    const rawEventType = data.eventType;
    const eventType =
      typeof rawEventType === 'string' || typeof rawEventType === 'number'
        ? String(rawEventType)
        : '';
    const eventId = getEventId(payload);

    let deliveryUnitId: string | null;
    try {
      deliveryUnitId = await this.prisma.$transaction(
        async (transaction) => {
          const event = await transaction.webhookEvent.create({
            data: {
              source: 'PROVIDER',
              eventId,
              eventType,
              payload: JSON.parse(
                JSON.stringify(payload),
              ) as Prisma.InputJsonValue,
            },
          });

          let unitToDeliver: string | null = null;
          if (eventType === '1') {
            unitToDeliver = await this.handleOrderCreated(
              transaction,
              payload,
              data,
            );
          } else if (eventType === '4') {
            await this.handleProfileStatus(transaction, data);
          } else if (eventType === '5') {
            await this.handleOrderStatus(transaction, data);
          }

          await transaction.webhookEvent.update({
            where: { id: event.id },
            data: { processedAt: new Date() },
          });
          return unitToDeliver;
        },
        { maxWait: 10_000, timeout: 10_000 },
      );
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        return SUCCESS_ACK;
      }
      throw error;
    }

    if (deliveryUnitId) {
      await this.deliveryService.deliverUnit(deliveryUnitId);
    }
    return SUCCESS_ACK;
  }

  private async handleOrderCreated(
    transaction: Prisma.TransactionClient,
    payload: ProviderWebhookPayload,
    data: Record<string, unknown>,
  ): Promise<string | null> {
    const orderInfo = isRecord(data.orderInfo) ? data.orderInfo : {};
    const providerOrderNo = asNonEmptyString(orderInfo.orderNo);
    const channelOrderNo = asNonEmptyString(orderInfo.channelOrderNo);
    const selectors: Prisma.EsimUnitWhereInput[] = [];
    if (providerOrderNo) {
      selectors.push({ providerOrderNo });
    }
    if (channelOrderNo) {
      selectors.push({ channelOrderNo });
    }
    if (selectors.length === 0) {
      return null;
    }

    const unit = await transaction.esimUnit.findFirst({
      where: { OR: selectors },
      include: { orderItem: true },
    });
    if (
      !unit ||
      unit.status === EsimUnitStatus.DELIVERED ||
      unit.status === EsimUnitStatus.REVOKED ||
      unit.revokedAt !== null
    ) {
      return null;
    }

    const rawProviderCode = payload.code;
    const providerCode =
      typeof rawProviderCode === 'string' ||
      typeof rawProviderCode === 'number'
        ? String(rawProviderCode)
        : '';
    if (providerCode !== '0000') {
      await transaction.esimUnit.update({
        where: { id: unit.id },
        data: {
          status: EsimUnitStatus.FAILED,
          failureReason: getProviderFailure(payload),
        },
      });
      await this.recomputeOrderStatus(transaction, unit.orderItem.orderId);
      return null;
    }

    const deliveredAt = new Date();
    const latestActivationTime = parseDate(orderInfo.latestActivationTime);
    await transaction.esimUnit.update({
      where: { id: unit.id },
      data: {
        status: EsimUnitStatus.DELIVERED,
        providerOrderNo: providerOrderNo ?? undefined,
        iccid: asNonEmptyString(orderInfo.iccid) ?? undefined,
        lpaString: asNonEmptyString(orderInfo.qrCode) ?? undefined,
        latestActivationTime: latestActivationTime ?? undefined,
        deliveredAt,
        failureReason: null,
      },
    });
    await this.recomputeOrderStatus(transaction, unit.orderItem.orderId);
    return unit.id;
  }

  private async handleProfileStatus(
    transaction: Prisma.TransactionClient,
    data: Record<string, unknown>,
  ): Promise<void> {
    for (const profile of getDataRecords(data.data)) {
      const iccid = asNonEmptyString(profile.iccid);
      if (!iccid) {
        continue;
      }
      const installedAt = parseDate(profile.installTime);
      await transaction.esimUnit.updateMany({
        where: { iccid },
        data: {
          profileState: asNonEmptyString(profile.state) ?? undefined,
          installedAt: installedAt ?? undefined,
        },
      });
    }
  }

  private async handleOrderStatus(
    transaction: Prisma.TransactionClient,
    data: Record<string, unknown>,
  ): Promise<void> {
    for (const orderInfo of getDataRecords(data.data)) {
      const providerOrderNo = asNonEmptyString(orderInfo.orderNo);
      const providerOrderStatus = asNonEmptyString(orderInfo.orderStatus);
      if (!providerOrderNo || !providerOrderStatus) {
        continue;
      }
      await transaction.esimUnit.updateMany({
        where: { providerOrderNo },
        data: { providerOrderStatus },
      });
    }
  }

  private async recomputeOrderStatus(
    transaction: Prisma.TransactionClient,
    orderId: string,
  ): Promise<void> {
    const units = await transaction.esimUnit.findMany({
      where: { orderItem: { orderId } },
      select: { status: true },
    });
    if (units.length === 0) {
      return;
    }

    const allDelivered = units.every(
      (unit) => unit.status === EsimUnitStatus.DELIVERED,
    );
    const allFailed = units.every(
      (unit) => unit.status === EsimUnitStatus.FAILED,
    );
    const hasTerminalUnit = units.some(
      (unit) =>
        unit.status === EsimUnitStatus.DELIVERED ||
        unit.status === EsimUnitStatus.FAILED,
    );
    const status = allDelivered
      ? OrderStatus.FULFILLED
      : allFailed
        ? OrderStatus.FAILED
        : hasTerminalUnit
          ? OrderStatus.PARTIALLY_FULFILLED
          : OrderStatus.PROCESSING;

    await transaction.order.update({
      where: { id: orderId },
      data: { status },
    });
  }
}

function getDataRecords(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isRecord);
}

function getEventId(payload: ProviderWebhookPayload): string {
  const eventId = asNonEmptyString(payload.eventId);
  if (eventId) {
    return eventId;
  }
  const signature = asNonEmptyString(payload.sign);
  if (signature) {
    return signature;
  }
  return createHash('sha256')
    .update(JSON.stringify(payload) ?? '')
    .digest('hex');
}

function getProviderFailure(payload: ProviderWebhookPayload): string {
  return [
    asErrorText(payload.code),
    asNonEmptyString(payload.msg),
    asErrorText(payload.subCode),
    asNonEmptyString(payload.subMsg),
  ]
    .filter((part): part is string => part !== null)
    .join(': ');
}

function asErrorText(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.length > 0 ? value : null;
  }
  return typeof value === 'number' ? String(value) : null;
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string') {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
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

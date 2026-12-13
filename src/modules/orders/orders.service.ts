import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Channel, EsimUnitStatus, OrderStatus, Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ProviderClient } from '../../integrations/provider/provider.client';
import { LazadaClient } from '../../integrations/lazada/lazada.client';
import { ShopeeClient } from '../../integrations/shopee/shopee.client';

export interface IngestOrderItemInput {
  listingVariationId?: string;
  externalSkuId?: string;
  quantity: number;
}

export interface IngestOrderInput {
  channel: Channel;
  externalOrderId: string;
  buyerName?: string | null;
  buyerEmail?: string | null;
  items: readonly IngestOrderItemInput[];
  paymentFeeMyr?: Decimal.Value;
}

interface PendingProviderOrder {
  unitId: string;
  productCode: string;
  channelOrderNo: string;
  idempotencyKey: string;
}

type OrderWithUnits = Prisma.OrderGetPayload<{
  include: { items: { include: { esimUnits: true } } };
}>;

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly providerClient: ProviderClient,
    private readonly shopeeClient: ShopeeClient,
    private readonly lazadaClient: LazadaClient,
  ) {}

  async ingestOrder(input: IngestOrderInput) {
    if (!input.externalOrderId || input.items.length === 0) {
      throw new BadRequestException(
        'An external order ID and at least one item are required',
      );
    }

    const existing = await this.findOrder(input.channel, input.externalOrderId);
    if (existing) {
      return this.toOrderResult(existing, true);
    }

    const payout =
      input.channel === Channel.SHOPEE_MY
        ? await this.shopeeClient.getOrderPayout(input.externalOrderId)
        : input.channel === Channel.LAZADA_MY
          ? await this.lazadaClient.getOrderPayout(input.externalOrderId)
          : null;

    let orderId: string;
    let pendingProviderOrders: PendingProviderOrder[];
    try {
      const created = await this.prisma.$transaction(
        async (transaction) => {
          const [config, variations] = await Promise.all([
            transaction.systemConfig.findUnique({
              where: { id: 'default' },
            }),
            this.findVariations(transaction, input),
          ]);

          if (!config) {
            throw new InternalServerErrorException(
              'SystemConfig "default" is missing; run the catalogue seed first',
            );
          }

          const variationsById = new Map(
            variations.map((variation) => [variation.id, variation]),
          );
          const variationsBySku = new Map<
            string,
            (typeof variations)[number]
          >();
          for (const variation of variations) {
            if (variation.externalSkuId) {
              const existingSku = variationsBySku.get(variation.externalSkuId);
              if (existingSku) {
                throw new BadRequestException(
                  `External SKU "${variation.externalSkuId}" maps to multiple variations`,
                );
              }
              variationsBySku.set(variation.externalSkuId, variation);
            }
          }

          const resolvedItems = input.items.map((item) => {
            if (
              !Number.isInteger(item.quantity) ||
              item.quantity < 1 ||
              Boolean(item.listingVariationId) === Boolean(item.externalSkuId)
            ) {
              throw new BadRequestException(
                'Each item must have a positive integer quantity and exactly one variation identifier',
              );
            }

            const variation = item.listingVariationId
              ? variationsById.get(item.listingVariationId)
              : variationsBySku.get(item.externalSkuId!);
            if (!variation) {
              throw new BadRequestException(
                `Listing variation "${item.listingVariationId ?? item.externalSkuId}" was not found for ${input.channel}`,
              );
            }
            return { item, variation };
          });

          const calculatedGross = resolvedItems.reduce(
            (total, { item, variation }) =>
              total.plus(
                new Decimal(variation.effectivePriceMyr).mul(item.quantity),
              ),
            new Decimal(0),
          );
          const grossAmountMyr = payout
            ? new Decimal(payout.grossAmountMyr)
            : calculatedGross.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          const channelFeeMyr = payout
            ? new Decimal(payout.channelFeeMyr)
            : new Decimal(input.paymentFeeMyr ?? 0);
          const netChannelPayoutMyr = payout
            ? new Decimal(payout.netChannelPayoutMyr)
            : grossAmountMyr.minus(channelFeeMyr);
          const payoutSource = payout?.payoutSource ?? 'WEBSITE_NET';

          const order = await transaction.order.create({
            data: {
              channel: input.channel,
              externalOrderId: input.externalOrderId,
              buyerName: input.buyerName ?? null,
              buyerEmail: input.buyerEmail ?? null,
              status: OrderStatus.PENDING,
              fxRateSnapshot: config.usdToMyrRate,
              grossAmountMyr,
              channelFeeMyr,
              netChannelPayoutMyr,
              payoutSource,
            },
          });

          const pending: PendingProviderOrder[] = [];
          for (const [
            itemIndex,
            { item, variation },
          ] of resolvedItems.entries()) {
            const orderItem = await transaction.orderItem.create({
              data: {
                orderId: order.id,
                listingVariationId: variation.id,
                providerProductId: variation.providerProductId,
                quantity: item.quantity,
                unitPriceMyr: variation.effectivePriceMyr,
                unitCostUsd: variation.providerProduct.netPriceUsd,
              },
            });

            for (
              let unitIndex = 1;
              unitIndex <= item.quantity;
              unitIndex += 1
            ) {
              const channelOrderNo = `${order.id}-${itemIndex}-${unitIndex}`;
              const idempotencyKey = randomUUID();
              const unit = await transaction.esimUnit.create({
                data: {
                  orderItemId: orderItem.id,
                  unitIndex,
                  idempotencyKey,
                  channelOrderNo,
                  costUsd: variation.providerProduct.netPriceUsd,
                  status: EsimUnitStatus.PENDING_ORDER,
                },
              });
              pending.push({
                unitId: unit.id,
                productCode: variation.providerProduct.providerProductCode,
                channelOrderNo: unit.channelOrderNo,
                idempotencyKey: unit.idempotencyKey,
              });
            }
          }

          return {
            orderId: order.id,
            pendingProviderOrders: pending,
          };
        },
        { maxWait: 10_000, timeout: 60_000 },
      );
      orderId = created.orderId;
      pendingProviderOrders = created.pendingProviderOrders;
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const duplicate = await this.findOrder(
          input.channel,
          input.externalOrderId,
        );
        if (duplicate) {
          return this.toOrderResult(duplicate, true);
        }
      }
      throw error;
    }

    let successfulProviderOrders = 0;
    for (const pending of pendingProviderOrders) {
      let providerOrder: { providerOrderNo: string };
      try {
        providerOrder = await this.providerClient.createOrder({
          productCode: pending.productCode,
          channelOrderNo: pending.channelOrderNo,
          idempotencyKey: pending.idempotencyKey,
        });
      } catch (error) {
        await this.prisma.esimUnit.update({
          where: { id: pending.unitId },
          data: {
            status: EsimUnitStatus.FAILED,
            failureReason: getErrorMessage(error),
          },
        });
        continue;
      }

      await this.prisma.esimUnit.update({
        where: { id: pending.unitId },
        data: {
          status: EsimUnitStatus.ORDERED,
          providerOrderNo: providerOrder.providerOrderNo,
        },
      });
      successfulProviderOrders += 1;
    }

    await this.prisma.order.update({
      where: { id: orderId },
      data: {
        status:
          successfulProviderOrders > 0
            ? OrderStatus.PROCESSING
            : OrderStatus.FAILED,
      },
    });

    const order = await this.findOrder(input.channel, input.externalOrderId);
    if (!order) {
      throw new Error(`Created order "${orderId}" could not be retrieved`);
    }
    return this.toOrderResult(order, false);
  }

  async getOrderEsims(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true },
    });
    if (!order) {
      throw new NotFoundException(`Order "${orderId}" was not found`);
    }

    const units = await this.prisma.esimUnit.findMany({
      where: { orderItem: { orderId } },
      orderBy: [{ orderItemId: 'asc' }, { unitIndex: 'asc' }],
    });
    return units.map((unit) =>
      unit.status === EsimUnitStatus.REVOKED || unit.revokedAt !== null
        ? { ...unit, lpaString: null, qrCodeUrl: null }
        : unit,
    );
  }

  private async findVariations(
    transaction: Prisma.TransactionClient,
    input: IngestOrderInput,
  ) {
    const listingVariationIds = [
      ...new Set(
        input.items.flatMap((item) =>
          item.listingVariationId ? [item.listingVariationId] : [],
        ),
      ),
    ];
    const externalSkuIds = [
      ...new Set(
        input.items.flatMap((item) =>
          item.externalSkuId ? [item.externalSkuId] : [],
        ),
      ),
    ];
    const selectors: Prisma.ListingVariationWhereInput[] = [];
    if (listingVariationIds.length > 0) {
      selectors.push({ id: { in: listingVariationIds } });
    }
    if (externalSkuIds.length > 0) {
      selectors.push({ externalSkuId: { in: externalSkuIds } });
    }

    return transaction.listingVariation.findMany({
      where: { channel: input.channel, OR: selectors },
      include: { providerProduct: true },
    });
  }

  private async findOrder(channel: Channel, externalOrderId: string) {
    return this.prisma.order.findUnique({
      where: {
        channel_externalOrderId: { channel, externalOrderId },
      },
      include: { items: { include: { esimUnits: true } } },
    });
  }

  private toOrderResult(order: OrderWithUnits, duplicate: boolean) {
    return {
      order,
      esimUnits: order.items.flatMap((item) => item.esimUnits),
      duplicate,
    };
  }
}

function isUniqueConstraintError(
  error: unknown,
): error is Prisma.PrismaClientKnownRequestError {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Provider order failed';
}

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  EsimUnitStatus,
  OrderStatus,
  Prisma,
  RefundStatus,
} from '@prisma/client';
import Decimal from 'decimal.js';
import { PrismaService } from '../../common/prisma/prisma.service';
import { usdToMyr } from '../../common/utils/money.util';
import { CreateRefundDto } from './dto/create-refund.dto';
import { RecordProviderCreditDto } from './dto/record-provider-credit.dto';

@Injectable()
export class RefundsService {
  constructor(private readonly prisma: PrismaService) {}

  async createRefund(orderId: string, dto: CreateRefundDto) {
    const unitIds = [...new Set(dto.esimUnitIds)];
    if (unitIds.length !== dto.esimUnitIds.length) {
      throw new BadRequestException('esimUnitIds must not contain duplicates');
    }

    try {
      return await this.prisma.$transaction(
        async (transaction) => {
          const order = await transaction.order.findUnique({
            where: { id: orderId },
            include: { items: { include: { esimUnits: true } } },
          });
          if (!order) {
            throw new NotFoundException(`Order "${orderId}" was not found`);
          }

          const units = await transaction.esimUnit.findMany({
            where: {
              id: { in: unitIds },
              orderItem: { orderId },
            },
            select: { id: true },
          });
          if (units.length !== unitIds.length) {
            throw new BadRequestException(
              'Every eSIM unit must belong to the requested order',
            );
          }

          const existingRefundUnit = await transaction.refundUnit.findFirst({
            where: { esimUnitId: { in: unitIds } },
            select: { esimUnitId: true },
          });
          if (existingRefundUnit) {
            throw createAlreadyRefundedException();
          }

          const refund = await transaction.refund.create({
            data: {
              orderId,
              externalRefundId: dto.externalRefundId ?? null,
              reason: dto.reason,
              status: RefundStatus.PENDING_PROVIDER_CREDIT,
              buyerRefundMyr: new Decimal(dto.buyerRefundMyr),
              providerCreditUsd: new Decimal(0),
              providerCreditMyr: new Decimal(0),
              fxRateUsed: order.fxRateSnapshot,
              units: {
                create: unitIds.map((esimUnitId) => ({ esimUnitId })),
              },
            },
            include: { units: { include: { esimUnit: true } } },
          });

          await transaction.esimUnit.updateMany({
            where: { id: { in: unitIds } },
            data: {
              status: EsimUnitStatus.REVOKED,
              revokedAt: new Date(),
            },
          });

          const orderUnits = await transaction.esimUnit.findMany({
            where: { orderItem: { orderId } },
            select: { status: true },
          });
          if (
            orderUnits.length > 0 &&
            orderUnits.every((unit) => unit.status === EsimUnitStatus.REVOKED)
          ) {
            await transaction.order.update({
              where: { id: orderId },
              data: { status: OrderStatus.CANCELLED },
            });
          }

          return transaction.refund.findUniqueOrThrow({
            where: { id: refund.id },
            include: { units: { include: { esimUnit: true } } },
          });
        },
        { maxWait: 10_000, timeout: 30_000 },
      );
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const alreadyRefunded = await this.prisma.refundUnit.findFirst({
          where: { esimUnitId: { in: unitIds } },
          select: { esimUnitId: true },
        });
        if (alreadyRefunded) {
          throw createAlreadyRefundedException();
        }
      }
      throw error;
    }
  }

  async recordProviderCredit(refundId: string, dto: RecordProviderCreditDto) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
    });
    if (!refund) {
      throw new NotFoundException(`Refund "${refundId}" was not found`);
    }

    const providerCreditUsd = new Decimal(dto.providerCreditUsd);
    const providerCreditMyr = usdToMyr(providerCreditUsd, refund.fxRateUsed);
    return this.prisma.refund.update({
      where: { id: refundId },
      data: {
        providerCreditUsd,
        providerCreditMyr,
        adminNotes: dto.adminNotes,
        status: RefundStatus.COMPLETED,
      },
    });
  }
}

function createAlreadyRefundedException(): ConflictException {
  return new ConflictException({
    code: 'UNIT_ALREADY_REFUNDED',
    message: 'One or more eSIM units have already been refunded',
  });
}

function isUniqueConstraintError(
  error: unknown,
): error is Prisma.PrismaClientKnownRequestError {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

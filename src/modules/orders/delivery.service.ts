import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EsimUnitStatus } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';

@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(private readonly prisma: PrismaService) {}

  async deliverUnit(
    unitId: string,
  ): Promise<{ delivered: boolean; reason?: string }> {
    const unit = await this.prisma.esimUnit.findUnique({
      where: { id: unitId },
      select: { id: true, status: true, revokedAt: true },
    });

    if (!unit) {
      throw new NotFoundException(`eSIM unit "${unitId}" was not found`);
    }

    if (unit.status === EsimUnitStatus.REVOKED || unit.revokedAt !== null) {
      return { delivered: false, reason: 'UNIT_REVOKED' };
    }

    this.logger.log(
      JSON.stringify({
        event: 'order.unit.delivery.stub',
        unitId: unit.id,
      }),
    );
    return { delivered: true };
  }
}

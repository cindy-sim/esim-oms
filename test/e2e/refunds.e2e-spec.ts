import { randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import {
  Channel,
  EsimUnitStatus,
  OrderStatus,
  PackType,
  RefundReason,
  RefundStatus,
} from '@prisma/client';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { HttpExceptionFilter } from '../../src/common/filters/http-exception.filter';
import { ProviderClient } from '../../src/integrations/provider/provider.client';
import { AppModule } from '../../src/app.module';

describe('Refunds and eSIM revocation (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let adminApiKey: string;

  const suiteId = `refunds-e2e-${randomUUID()}`;
  const externalOrderIds = [
    `${suiteId}-pre-activation`,
    `${suiteId}-post-activation`,
    `${suiteId}-partial`,
  ];
  const productCode = `${suiteId}-product`;
  const listingId = `${suiteId}-listing`;
  const variationId = `${suiteId}-variation`;

  beforeAll(async () => {
    const providerClient = {
      createOrder: jest
        .fn()
        .mockImplementation(
          async ({ channelOrderNo }: { channelOrderNo: string }) => ({
            providerOrderNo: `PROV-${channelOrderNo}`,
          }),
        ),
    };
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ProviderClient)
      .useValue(providerClient)
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    prisma = app.get(PrismaService);
    adminApiKey = app.get(ConfigService).getOrThrow<string>('ADMIN_API_KEY');

    await prisma.systemConfig.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        usdToMyrRate: '4.0000',
        defaultMarkup: '1.5000',
      },
      update: {},
    });
    const product = await prisma.providerProduct.create({
      data: {
        providerProductCode: productCode,
        name: 'Refund e2e product',
        countryCode: 'CN',
        countryName: 'China',
        countryCodes: ['CN'],
        packType: PackType.DATA_PACK,
        dataAllowanceMb: 1024,
        dataLabel: '1GB',
        isUnlimited: false,
        validityDays: 30,
        netPriceUsd: '2.0000',
      },
    });
    await prisma.channelListing.create({
      data: {
        id: listingId,
        channel: Channel.WEBSITE,
        title: 'Refund e2e listing',
        countryCode: 'CN',
        packType: PackType.DATA_PACK,
        tier1Name: 'Data',
        tier2Name: 'Days',
        minPriceMyr: '20.00',
        maxPriceMyr: '20.00',
        priceRatio: '1.0000',
      },
    });
    await prisma.listingVariation.create({
      data: {
        id: variationId,
        listingId,
        providerProductId: product.id,
        channel: Channel.WEBSITE,
        tier1Value: '1GB',
        tier2Value: '30',
        effectivePriceMyr: '20.00',
      },
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.order.deleteMany({
        where: { externalOrderId: { in: externalOrderIds } },
      });
      await prisma.listingVariation.deleteMany({
        where: { id: variationId },
      });
      await prisma.channelListing.deleteMany({
        where: { id: listingId },
      });
      await prisma.providerProduct.deleteMany({
        where: { providerProductCode: productCode },
      });
    }
    if (app) {
      await app.close();
    }
  });

  it('records a pre-activation full refund and later provider credit', async () => {
    const { order, units } = await createWebsiteOrder(externalOrderIds[0], 1);
    const response = await request(app.getHttpServer())
      .post(`/api/orders/${order.id}/refunds`)
      .send({
        externalRefundId: `${suiteId}-refund-pre`,
        esimUnitIds: [units[0].id],
        reason: RefundReason.PRE_ACTIVATION,
        buyerRefundMyr: 20,
      })
      .expect(201);

    expect(response.body.status).toBe(RefundStatus.PENDING_PROVIDER_CREDIT);
    expect(response.body.buyerRefundMyr).toBe('20');
    expect(response.body.providerCreditUsd).toBe('0');
    expect(response.body.providerCreditMyr).toBe('0');

    const revokedUnit = await prisma.esimUnit.findUniqueOrThrow({
      where: { id: units[0].id },
    });
    expect(revokedUnit.status).toBe(EsimUnitStatus.REVOKED);
    expect(revokedUnit.revokedAt).not.toBeNull();
    const cancelledOrder = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(cancelledOrder.status).toBe(OrderStatus.CANCELLED);

    const creditResponse = await request(app.getHttpServer())
      .patch(`/api/refunds/${response.body.id}/provider-credit`)
      .set('x-api-key', adminApiKey)
      .send({ providerCreditUsd: 2.5, adminNotes: 'Provider credit received' })
      .expect(200);
    expect(creditResponse.body.status).toBe(RefundStatus.COMPLETED);
    expect(creditResponse.body.providerCreditUsd).toBe('2.5');
    expect(creditResponse.body.providerCreditMyr).toBe('10');
  });

  it('keeps post-activation provider credit pending until admin records it', async () => {
    const { order, units } = await createWebsiteOrder(externalOrderIds[1], 1);
    await prisma.esimUnit.update({
      where: { id: units[0].id },
      data: {
        status: EsimUnitStatus.DELIVERED,
        deliveredAt: new Date(),
        profileState: 'Installed',
        installedAt: new Date(),
        lpaString: 'LPA:1$provider.example$active',
      },
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { status: OrderStatus.FULFILLED },
    });

    const response = await request(app.getHttpServer())
      .post(`/api/orders/${order.id}/refunds`)
      .send({
        externalRefundId: `${suiteId}-refund-post`,
        esimUnitIds: [units[0].id],
        reason: RefundReason.POST_ACTIVATION,
        buyerRefundMyr: 10,
      })
      .expect(201);

    expect(response.body.buyerRefundMyr).toBe('10');
    expect(response.body.providerCreditUsd).toBe('0');
    expect(response.body.status).toBe(RefundStatus.PENDING_PROVIDER_CREDIT);
    const savedRefund = await prisma.refund.findUniqueOrThrow({
      where: { id: response.body.id },
    });
    expect(savedRefund.providerCreditUsd.toString()).toBe('0');
    expect(savedRefund.status).toBe(RefundStatus.PENDING_PROVIDER_CREDIT);
  });

  it('partially revokes units, redacts only revoked eSIM data and prevents a second refund', async () => {
    const { order, units } = await createWebsiteOrder(externalOrderIds[2], 3);
    for (const [index, unit] of units.entries()) {
      await prisma.esimUnit.update({
        where: { id: unit.id },
        data: {
          status: EsimUnitStatus.DELIVERED,
          deliveredAt: new Date(),
          lpaString: `LPA:1$provider.example$active-${index}`,
          qrCodeUrl: `https://example.test/qr/${index}`,
        },
      });
    }
    await prisma.order.update({
      where: { id: order.id },
      data: { status: OrderStatus.FULFILLED },
    });

    await request(app.getHttpServer())
      .post(`/api/orders/${order.id}/refunds`)
      .send({
        externalRefundId: `${suiteId}-refund-partial`,
        esimUnitIds: [units[0].id],
        reason: RefundReason.PARTIAL_CANCELLATION,
        buyerRefundMyr: 20,
      })
      .expect(201);

    const esimResponse = await request(app.getHttpServer())
      .get(`/api/orders/${order.id}/esims`)
      .expect(200);
    const responseById = new Map(
      (
        esimResponse.body as Array<{
          id: string;
          status: EsimUnitStatus;
          lpaString: string | null;
          qrCodeUrl: string | null;
        }>
      ).map((unit) => [unit.id, unit]),
    );
    expect(responseById.get(units[0].id)).toMatchObject({
      status: EsimUnitStatus.REVOKED,
      lpaString: null,
      qrCodeUrl: null,
    });
    for (const unit of units.slice(1)) {
      expect(responseById.get(unit.id)).toMatchObject({
        status: EsimUnitStatus.DELIVERED,
      });
      expect(responseById.get(unit.id)?.lpaString).not.toBeNull();
      expect(responseById.get(unit.id)?.qrCodeUrl).not.toBeNull();
    }

    const duplicateResponse = await request(app.getHttpServer())
      .post(`/api/orders/${order.id}/refunds`)
      .send({
        externalRefundId: `${suiteId}-refund-partial-again`,
        esimUnitIds: [units[0].id],
        reason: RefundReason.PARTIAL_CANCELLATION,
        buyerRefundMyr: 20,
      })
      .expect(409);
    expect(duplicateResponse.body.error).toMatchObject({
      code: 'UNIT_ALREADY_REFUNDED',
    });
  });

  async function createWebsiteOrder(externalOrderId: string, quantity: number) {
    const response = await request(app.getHttpServer())
      .post('/api/orders/website')
      .send({
        externalOrderId,
        buyerName: 'Refund Test Buyer',
        buyerEmail: 'refund@example.test',
        items: [{ listingVariationId: variationId, quantity }],
      })
      .expect(201);
    return {
      order: response.body.order as { id: string },
      units: response.body.esimUnits as Array<{ id: string }>,
    };
  }
});

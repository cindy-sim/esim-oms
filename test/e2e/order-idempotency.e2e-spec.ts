import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Channel, EsimUnitStatus, PackType } from '@prisma/client';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { computeProviderMd5Sign } from '../../src/integrations/provider/provider.client';
import { ProviderClient } from '../../src/integrations/provider/provider.client';
import { AppModule } from '../../src/app.module';

describe('Order ingestion and provider webhooks (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let providerClient: { createOrder: jest.Mock };
  let webhookSecret: string;

  const suiteId = `e2e-${randomUUID()}`;
  const externalOrderIds = [
    `${suiteId}-units`,
    `${suiteId}-webhook`,
    `${suiteId}-failure`,
  ];
  const productCode = `${suiteId}-product`;
  const listingId = `${suiteId}-listing`;
  const variationId = `${suiteId}-variation`;

  beforeAll(async () => {
    providerClient = {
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
    await app.init();
    prisma = app.get(PrismaService);
    webhookSecret = app
      .get(ConfigService)
      .getOrThrow<string>('PROVIDER_WEBHOOK_SECRET');

    await prisma.systemConfig.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        usdToMyrRate: '4.0000',
        defaultMarkup: '1.5000',
      },
      update: {},
    });
    await prisma.providerProduct.create({
      data: {
        providerProductCode: productCode,
        name: 'E2E test product',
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
        title: 'E2E test listing',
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
        providerProductId: (
          await prisma.providerProduct.findUniqueOrThrow({
            where: { providerProductCode: productCode },
            select: { id: true },
          })
        ).id,
        channel: Channel.WEBSITE,
        tier1Value: '1GB',
        tier2Value: '30',
        effectivePriceMyr: '20.00',
      },
    });
  });

  afterAll(async () => {
    await prisma.webhookEvent.deleteMany({
      where: { eventId: { startsWith: suiteId } },
    });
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
    await app.close();
  });

  it('expands quantity into distinct units and deduplicates external order IDs', async () => {
    const payload = {
      externalOrderId: externalOrderIds[0],
      buyerName: 'E2E Buyer',
      buyerEmail: 'buyer@example.test',
      items: [{ listingVariationId: variationId, quantity: 3 }],
    };

    const firstResponse = await request(app.getHttpServer())
      .post('/api/orders/website')
      .send(payload)
      .expect(201);
    expect(firstResponse.body.duplicate).toBe(false);

    const order = await prisma.order.findUniqueOrThrow({
      where: {
        channel_externalOrderId: {
          channel: Channel.WEBSITE,
          externalOrderId: payload.externalOrderId,
        },
      },
      include: { items: { include: { esimUnits: true } } },
    });
    expect(order.items).toHaveLength(1);
    expect(order.items[0].quantity).toBe(3);
    expect(order.items[0].esimUnits).toHaveLength(3);
    expect(
      new Set(order.items[0].esimUnits.map((unit) => unit.idempotencyKey)).size,
    ).toBe(3);
    expect(providerClient.createOrder).toHaveBeenCalledTimes(3);

    const duplicateResponse = await request(app.getHttpServer())
      .post('/api/orders/website')
      .send(payload)
      .expect(200);
    expect(duplicateResponse.body.duplicate).toBe(true);
    expect(providerClient.createOrder).toHaveBeenCalledTimes(3);
    expect(
      await prisma.order.count({
        where: {
          channel: Channel.WEBSITE,
          externalOrderId: payload.externalOrderId,
        },
      }),
    ).toBe(1);
    expect(
      await prisma.esimUnit.count({
        where: {
          orderItem: { orderId: order.id },
        },
      }),
    ).toBe(3);
  });

  it('processes a signed provider event once and marks the unit delivered', async () => {
    const orderResponse = await request(app.getHttpServer())
      .post('/api/orders/website')
      .send({
        externalOrderId: externalOrderIds[1],
        buyerName: 'E2E Buyer',
        buyerEmail: 'buyer@example.test',
        items: [{ listingVariationId: variationId, quantity: 1 }],
      })
      .expect(201);
    const unit = orderResponse.body.esimUnits[0] as {
      id: string;
      channelOrderNo: string;
      providerOrderNo: string;
    };

    const payload = signedProviderPayload(
      {
        eventId: `${suiteId}-delivery`,
        code: '0000',
        msg: 'success',
        data: {
          eventType: 1,
          businessType: 'ESIM',
          orderInfo: {
            orderNo: unit.providerOrderNo,
            channelOrderNo: unit.channelOrderNo,
            iccid: '8986000000000000001',
            qrCode: 'LPA:1$provider.example$test-activation',
            latestActivationTime: '2026-01-09T14:26:03Z',
          },
        },
      },
      webhookSecret,
    );
    const expectedAck = { code: '0000', msg: 'success' };

    await request(app.getHttpServer())
      .post('/api/webhooks/provider')
      .send(payload)
      .expect(200, expectedAck);
    await request(app.getHttpServer())
      .post('/api/webhooks/provider')
      .send(payload)
      .expect(200, expectedAck);

    const deliveredUnit = await prisma.esimUnit.findUniqueOrThrow({
      where: { id: unit.id },
    });
    expect(deliveredUnit.status).toBe(EsimUnitStatus.DELIVERED);
    expect(deliveredUnit.iccid).toBe('8986000000000000001');
    expect(deliveredUnit.lpaString).toBe(
      'LPA:1$provider.example$test-activation',
    );
    expect(
      await prisma.webhookEvent.count({
        where: { source: 'PROVIDER', eventId: `${suiteId}-delivery` },
      }),
    ).toBe(1);
  });

  it('marks a unit failed when the provider reports an issuance failure', async () => {
    const orderResponse = await request(app.getHttpServer())
      .post('/api/orders/website')
      .send({
        externalOrderId: externalOrderIds[2],
        buyerName: 'E2E Buyer',
        buyerEmail: 'buyer@example.test',
        items: [{ listingVariationId: variationId, quantity: 1 }],
      })
      .expect(201);
    const unit = orderResponse.body.esimUnits[0] as {
      id: string;
      channelOrderNo: string;
    };
    const payload = signedProviderPayload(
      {
        eventId: `${suiteId}-failure`,
        code: '5044',
        msg: 'No card available',
        data: {
          eventType: 1,
          businessType: 'ESIM',
          orderInfo: { channelOrderNo: unit.channelOrderNo },
        },
      },
      webhookSecret,
    );

    await request(app.getHttpServer())
      .post('/api/webhooks/provider')
      .send(payload)
      .expect(200, { code: '0000', msg: 'success' });

    const failedUnit = await prisma.esimUnit.findUniqueOrThrow({
      where: { id: unit.id },
    });
    expect(failedUnit.status).toBe(EsimUnitStatus.FAILED);
    expect(failedUnit.failureReason).toContain('5044');
  });
});

function signedProviderPayload(
  payload: Record<string, unknown>,
  secret: string,
): Record<string, unknown> {
  return {
    ...payload,
    sign: computeProviderMd5Sign(payload, secret),
  };
}

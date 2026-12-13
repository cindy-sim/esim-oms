import { Body, Controller, Get, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Channel } from '@prisma/client';
import { OrdersService } from './orders.service';
import { CreateWebsiteOrderDto } from './dto/create-website-order.dto';

@Controller('api/orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post('website')
  async createWebsiteOrder(
    @Body() dto: CreateWebsiteOrderDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.ordersService.ingestOrder({
      channel: Channel.WEBSITE,
      externalOrderId: dto.externalOrderId,
      buyerName: dto.buyerName,
      buyerEmail: dto.buyerEmail,
      paymentFeeMyr: dto.paymentFeeMyr,
      items: dto.items,
    });
    response.status(result.duplicate ? 200 : 201);
    return result;
  }

  @Get(':orderId/esims')
  getOrderEsims(@Param('orderId') orderId: string) {
    return this.ordersService.getOrderEsims(orderId);
  }
}

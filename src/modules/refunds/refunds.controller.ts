import {
  Body,
  Controller,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AdminApiKeyGuard } from '../../common/guards/admin-api-key.guard';
import { CreateRefundDto } from './dto/create-refund.dto';
import { RecordProviderCreditDto } from './dto/record-provider-credit.dto';
import { RefundsService } from './refunds.service';

@Controller('api')
export class RefundsController {
  constructor(private readonly refundsService: RefundsService) {}

  @Post('orders/:orderId/refunds')
  createRefund(
    @Param('orderId') orderId: string,
    @Body() dto: CreateRefundDto,
  ) {
    return this.refundsService.createRefund(orderId, dto);
  }

  @Patch('refunds/:refundId/provider-credit')
  @UseGuards(AdminApiKeyGuard)
  recordProviderCredit(
    @Param('refundId') refundId: string,
    @Body() dto: RecordProviderCreditDto,
  ) {
    return this.refundsService.recordProviderCredit(refundId, dto);
  }
}

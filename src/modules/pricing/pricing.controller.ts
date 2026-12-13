import { Body, Controller, Param, Patch, Put, UseGuards } from '@nestjs/common';
import { AdminApiKeyGuard } from '../../common/guards/admin-api-key.guard';
import { PricingService } from './pricing.service';
import { UpdateConfigDto } from './dto/update-config.dto';
import { UpdateVariationPriceDto } from './dto/update-variation-price.dto';

@Controller('api')
export class PricingController {
  constructor(private readonly pricingService: PricingService) {}

  @Patch('config/pricing')
  @UseGuards(AdminApiKeyGuard)
  updateConfig(@Body() dto: UpdateConfigDto) {
    return this.pricingService.updateConfig(dto);
  }

  @Put('variations/:variationId/price')
  @UseGuards(AdminApiKeyGuard)
  updateVariationPrice(
    @Param('variationId') variationId: string,
    @Body() dto: UpdateVariationPriceDto,
  ) {
    return this.pricingService.updateVariationPrice(variationId, dto);
  }
}

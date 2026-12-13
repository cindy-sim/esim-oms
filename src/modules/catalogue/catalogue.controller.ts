import {
  Controller,
  Get,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { IsEnum, IsOptional, IsString, MinLength } from 'class-validator';
import { Channel, PackType } from '@prisma/client';
import { AdminApiKeyGuard } from '../../common/guards/admin-api-key.guard';
import { CatalogueService, ListingsFilter } from './catalogue.service';

class ListingsQueryDto implements ListingsFilter {
  @IsOptional()
  @IsEnum(Channel)
  channel?: Channel;

  @IsOptional()
  @IsString()
  @MinLength(2)
  country?: string;

  @IsOptional()
  @IsEnum(PackType)
  packType?: PackType;
}

@Controller('api')
export class CatalogueController {
  constructor(private readonly catalogueService: CatalogueService) {}

  @Get('listings')
  getListings(@Query() query: ListingsQueryDto) {
    return this.catalogueService.getListings(query);
  }

  @Post('catalogue/regroup')
  @UseGuards(AdminApiKeyGuard)
  regroup() {
    return this.catalogueService.regroup();
  }
}

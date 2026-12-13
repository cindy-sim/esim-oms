import { Controller, Get, Param, Query } from '@nestjs/common';
import { IsDateString, IsIn, IsOptional, IsString } from 'class-validator';
import { ProfitService } from './profit.service';
import { ReportingService } from './reporting.service';

class SummaryReportQueryDto {
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsString()
  @IsIn(['channel', 'country', 'channel,country'])
  groupBy?: string;
}

@Controller('api')
export class FinanceController {
  constructor(
    private readonly profitService: ProfitService,
    private readonly reportingService: ReportingService,
  ) {}

  @Get('orders/:orderId/profit')
  getOrderProfit(@Param('orderId') orderId: string) {
    return this.profitService.getOrderProfit(orderId);
  }

  @Get('reports/summary')
  getSummaryReport(@Query() query: SummaryReportQueryDto) {
    return this.reportingService.getSummaryReport(query);
  }
}

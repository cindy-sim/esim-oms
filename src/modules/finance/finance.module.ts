import { Module } from '@nestjs/common';
import { FinanceController } from './finance.controller';
import { ProfitService } from './profit.service';
import { ReportingService } from './reporting.service';

@Module({
  controllers: [FinanceController],
  providers: [ProfitService, ReportingService],
})
export class FinanceModule {}

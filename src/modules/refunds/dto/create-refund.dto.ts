import { RefundReason } from '@prisma/client';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsNumber,
  IsString,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class CreateRefundDto {
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  @MinLength(1)
  externalRefundId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  esimUnitIds!: string[];

  @IsEnum(RefundReason)
  reason!: RefundReason;

  @IsNumber()
  @Min(0)
  buyerRefundMyr!: number;
}

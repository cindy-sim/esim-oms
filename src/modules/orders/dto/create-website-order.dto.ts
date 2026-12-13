import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsInt,
  IsNumber,
  IsString,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class CreateWebsiteOrderItemDto {
  @IsString()
  @MinLength(1)
  listingVariationId!: string;

  @IsInt()
  @Min(1)
  quantity!: number;
}

export class CreateWebsiteOrderDto {
  @IsString()
  @MinLength(1)
  externalOrderId!: string;

  @IsString()
  @MinLength(1)
  buyerName!: string;

  @IsEmail()
  buyerEmail!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateWebsiteOrderItemDto)
  items!: CreateWebsiteOrderItemDto[];

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsNumber()
  @Min(0)
  paymentFeeMyr?: number;
}

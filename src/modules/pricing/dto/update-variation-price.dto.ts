import {
  IsDefined,
  IsNumber,
  IsPositive,
  ValidateIf,
} from 'class-validator';

export class UpdateVariationPriceDto {
  @ValidateIf((_object, value: unknown) => value !== null)
  @IsDefined()
  @IsNumber()
  @IsPositive()
  overridePriceMyr!: number | null;
}

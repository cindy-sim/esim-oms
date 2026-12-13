import { ValidateIf, IsNumber, IsPositive, Min } from 'class-validator';

export class UpdateConfigDto {
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsNumber()
  @IsPositive()
  usdToMyrRate?: number;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsNumber()
  @Min(1)
  defaultMarkup?: number;
}

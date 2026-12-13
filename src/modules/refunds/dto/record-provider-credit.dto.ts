import { IsNumber, IsString, Min, ValidateIf } from 'class-validator';

export class RecordProviderCreditDto {
  @IsNumber()
  @Min(0)
  providerCreditUsd!: number;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  adminNotes?: string;
}

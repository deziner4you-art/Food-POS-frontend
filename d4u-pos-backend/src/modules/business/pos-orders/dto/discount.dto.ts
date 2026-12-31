import { IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class ApproveDiscountDto {
  @IsNumber()
  store_id: number;

  @IsNumber()
  @Min(0.01)
  @Max(100)
  percent: number;

  @IsString()
  @MaxLength(64)
  discount_key: string;

  // Needed only when the logged-in user is not a manager.
  @IsOptional()
  @IsString()
  @MaxLength(30)
  manager_phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  manager_pin?: string;
}

export class SetDiscountKeyDto {
  @IsString()
  @MaxLength(64)
  key: string;
}

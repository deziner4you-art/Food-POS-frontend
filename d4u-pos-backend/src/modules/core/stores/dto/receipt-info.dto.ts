import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ReceiptInfoDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  footer?: string;
}

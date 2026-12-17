import { IsString, IsNotEmpty, IsOptional, MaxLength } from 'class-validator';

export class LoginDto {
  @IsString()
  @IsNotEmpty()
  phone: string;

  @IsString()
  @IsNotEmpty()
  pin: string;

  /** Google Authenticator code (or recovery code); only needed if the account has 2FA on. */
  @IsString()
  @IsOptional()
  @MaxLength(20)
  totp_code?: string;
}

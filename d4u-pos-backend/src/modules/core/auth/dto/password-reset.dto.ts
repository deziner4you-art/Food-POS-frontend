import { IsNotEmpty, IsOptional, IsString, Length, Matches, MaxLength, ValidateIf } from 'class-validator';

export class ForgotPasswordDto {
  /** Phone number (login id) or the email on the account. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  identifier: string;
}

export class ResetPasswordDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  identifier: string;

  // Email OTP (default) -- not required when resetting with an authenticator code.
  @ValidateIf((o) => !o.totp_code)
  @IsString()
  @Matches(/^\d{6}$/, { message: 'Verification code must be 6 digits.' })
  otp?: string;

  // Alternative to the email OTP for accounts that enabled Google Authenticator.
  @IsOptional()
  @IsString()
  @MaxLength(20)
  totp_code?: string;

  @IsString()
  @Length(4, 64, { message: 'New password must be 4 to 64 characters.' })
  new_pin: string;
}

export class TwoFactorCodeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  code: string;
}

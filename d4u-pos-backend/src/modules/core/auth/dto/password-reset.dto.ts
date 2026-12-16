import { IsNotEmpty, IsString, Length, Matches, MaxLength } from 'class-validator';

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

  @IsString()
  @Matches(/^\d{6}$/, { message: 'Verification code must be 6 digits.' })
  otp: string;

  @IsString()
  @Length(4, 64, { message: 'New password must be 4 to 64 characters.' })
  new_pin: string;
}

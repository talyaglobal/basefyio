import { IsEmail, IsNotEmpty, IsOptional, IsString, Length, MaxLength } from 'class-validator';

export class VerifySignupOtpDto {
  @IsEmail()
  @IsNotEmpty()
  email!: string;

  @IsString()
  @IsNotEmpty()
  @Length(6, 6)
  otp!: string;

  /** The password typed on the sign-up form; must match the pending request the code belongs to. */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  password?: string;
}

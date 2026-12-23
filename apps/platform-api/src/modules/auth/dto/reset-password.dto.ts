import { IsNotEmpty, IsString, Matches, MinLength } from 'class-validator';
import { minLengthContext, PASSWORD_MIN_LENGTH, passwordRule } from '../../../common/errors/auth-errors';

export class ResetPasswordDto {
  @IsString()
  @IsNotEmpty()
  token!: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, { context: minLengthContext })
  @Matches(/[A-Z]/, passwordRule('uppercase'))
  @Matches(/[a-z]/, passwordRule('lowercase'))
  @Matches(/[0-9]/, passwordRule('number'))
  @Matches(/[!-/:-@[-`{-~]/, passwordRule('punctuation'))
  password!: string;
}

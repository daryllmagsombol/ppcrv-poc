import { IsString, Length } from 'class-validator';

export class ResetPasswordDto {
  @IsString()
  @Length(12, 128, { message: 'password must be at least 12 characters' })
  new_password!: string;
}
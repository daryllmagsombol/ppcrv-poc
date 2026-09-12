import { IsString, Length, IsEmail, IsOptional, IsIn } from 'class-validator';

export class CreateUserDto {
  @IsString()
  @Length(3, 50)
  username!: string;

  @IsEmail()
  email!: string;

  @IsString()
  @Length(1, 100)
  first_name!: string;

  @IsString()
  @Length(1, 100)
  last_name!: string;

  @IsOptional()
  @IsString()
  @Length(0, 5)
  middle_initial?: string;

  @IsString()
  @Length(12, 128, { message: 'password must be at least 12 characters' })
  password!: string;

  @IsOptional()
  @IsIn(['ADMIN', 'VOLUNTEER', 'QA'])
  role?: 'ADMIN' | 'VOLUNTEER' | 'QA';
}
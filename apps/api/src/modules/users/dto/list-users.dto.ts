import { IsOptional, IsString, Matches } from 'class-validator';

export class ListUsersDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'page must be a numeric string' })
  page?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'limit must be a numeric string' })
  limit?: string;
}
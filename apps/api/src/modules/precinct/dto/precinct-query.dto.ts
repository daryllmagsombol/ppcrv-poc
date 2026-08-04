import { IsOptional, IsString, IsIn, Matches } from 'class-validator';

export class PrecinctQueryDto {
  @IsOptional()
  @IsString()
  reg?: string;

  @IsOptional()
  @IsString()
  prv?: string;

  @IsOptional()
  @IsString()
  mun?: string;

  @IsOptional()
  @IsString()
  brgy?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(['No', 'Partial', 'Yes'])
  validation_status?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'page must be a numeric string' })
  page?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'limit must be a numeric string' })
  limit?: string;
}

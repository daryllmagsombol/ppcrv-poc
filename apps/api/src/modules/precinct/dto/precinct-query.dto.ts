import { IsOptional, IsString, IsIn, Matches } from 'class-validator';
import { Transform } from 'class-transformer';

export const VALIDATION_STATUSES = [
  'NONE',
  'PARTIAL',
  'COMPLETE',
  'WITH_ELECTRONIC',
  'NO_ELECTRONIC',
  'NO_DATA',
] as const;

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
  @Transform(({ value }) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map(v => v.trim())
          .filter(v => v.length > 0)
      : value,
  )
  @IsIn(VALIDATION_STATUSES, { each: true })
  validation_status?: string[];

  @IsOptional()
  @IsIn(['YES', 'NO'])
  discrepancy?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'page must be a numeric string' })
  page?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'limit must be a numeric string' })
  limit?: string;
}

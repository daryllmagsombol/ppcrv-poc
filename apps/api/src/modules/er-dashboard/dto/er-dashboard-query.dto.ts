import { IsOptional, IsString } from 'class-validator';

export class ErDashboardQueryDto {
  @IsOptional()
  @IsString()
  reg?: string;

  @IsOptional()
  @IsString()
  prv?: string;

  @IsOptional()
  @IsString()
  mun?: string;
}

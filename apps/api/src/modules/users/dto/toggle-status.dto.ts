import { IsBoolean } from 'class-validator';

export class ToggleStatusDto {
  @IsBoolean()
  is_active!: boolean;
}
import { IsIn } from 'class-validator';

export class RunJobDto {
  @IsIn(['aggregate', 'ref_load'])
  jobType!: string;
}

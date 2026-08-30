import { IsIn } from 'class-validator';

export class UploadUrlDto {
  @IsIn(['results', 'precincts', 'candidates', 'parties', 'contest'])
  file!: string;

  @IsIn(['uploads', 'ref'])
  target!: string;
}

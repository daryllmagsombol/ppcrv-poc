import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { PrecinctService } from './precinct.service';
import { PrecinctQueryDto } from './dto/precinct-query.dto';
import { Public } from '../auth/public.decorator';

@Public()
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
@Controller('api/precincts')
export class PrecinctController {
  constructor(private readonly precinctService: PrecinctService) {}

  @Get()
  async getPrecincts(@Query() query: PrecinctQueryDto) {
    return this.precinctService.queryPrecincts(query);
  }
}

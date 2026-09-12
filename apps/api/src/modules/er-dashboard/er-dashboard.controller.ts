import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { UserRole } from '../auth/auth.types';
import { Roles } from '../auth/roles.decorator';
import { ErDashboardService } from './er-dashboard.service';
import { ErDashboardQueryDto } from './dto/er-dashboard-query.dto';

@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
@Roles(UserRole.VOLUNTEER, UserRole.QA)
@Controller('api/er-dashboard')
export class ErDashboardController {
  constructor(private readonly erDashboardService: ErDashboardService) {}

  @Get()
  getStats(@Query() query: ErDashboardQueryDto) {
    return this.erDashboardService.getStats(query);
  }
}

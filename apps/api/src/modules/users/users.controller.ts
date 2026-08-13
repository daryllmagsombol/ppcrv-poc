import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
  BadRequestException,
} from '@nestjs/common';
import { Request } from 'express';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ToggleStatusDto } from './dto/toggle-status.dto';
import { ListUsersDto } from './dto/list-users.dto';
import { Roles } from '../auth/roles.decorator';
import { UserRole, SafeUser } from '../auth/auth.types';

interface AuthedRequest extends Request {
  user?: SafeUser;
}

@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
@Controller('api/users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Roles(UserRole.ADMIN)
  @Get()
  async list(@Query() query: ListUsersDto) {
    return this.usersService.listUsers(query);
  }

  @Roles(UserRole.ADMIN)
  @Post()
  async create(@Body() dto: CreateUserDto, @Req() req: AuthedRequest) {
    const actor = (req.user as any)?.id;
    if (actor === undefined) {
      // Defensive: global guard already rejected unauthenticated reqs.
      throw new BadRequestException('Actor identity missing');
    }
    const created = await this.usersService.createUser(dto);
    await this.usersService.appendAudit(actor, 'CREATE_USER', created.id, `username=${dto.username}`);
    return created;
  }

  @Roles(UserRole.ADMIN)
  @Patch(':id/reset-password')
  async resetPassword(
    @Param('id') id: string,
    @Body() dto: ResetPasswordDto,
    @Req() req: AuthedRequest,
  ) {
    const targetId = Number.parseInt(id, 10);
    if (Number.isNaN(targetId)) throw new BadRequestException('Invalid user id');
    const actor = (req.user as any)?.id;
    const result = await this.usersService.resetPassword(targetId, dto);
    await this.usersService.appendAudit(actor, 'RESET_PASSWORD', targetId);
    return result;
  }

  @Roles(UserRole.ADMIN)
  @Patch(':id/status')
  async toggleStatus(
    @Param('id') id: string,
    @Body() dto: ToggleStatusDto,
    @Req() req: AuthedRequest,
  ) {
    const targetId = Number.parseInt(id, 10);
    if (Number.isNaN(targetId)) throw new BadRequestException('Invalid user id');
    const actor = (req.user as any)?.id;
    const result = await this.usersService.toggleStatus(targetId, dto);
    await this.usersService.appendAudit(
      actor,
      dto.is_active ? 'ACTIVATE' : 'DEACTIVATE',
      targetId,
    );
    return result;
  }
}
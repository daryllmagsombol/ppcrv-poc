import {
  Controller,
  Post,
  Get,
  Body,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
  UnauthorizedException,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { Public } from './public.decorator';
import { SafeUser } from './auth.types';

interface AuthedRequest extends Request {
  user?: SafeUser;
}

@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
@Controller('api/auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('login')
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const { user, token, session } = await this.authService.login(dto.username, dto.password);
    this.authService.setAuthCookies(res as unknown as Response, token, session);
    return { user };
  }

  @Post('logout')
  async logout(@Res({ passthrough: true }) res: Response) {
    this.authService.clearAuthCookies(res as unknown as Response);
    return { loggedOut: true };
  }

  @Get('me')
  async me(@Req() req: AuthedRequest) {
    const user = req.user;
    if (!user) throw new UnauthorizedException('Not authenticated');
    return user;
  }
}
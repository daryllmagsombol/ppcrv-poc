import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { ExecutionContext } from '@nestjs/common';
import { JwtAuthGuard, RolesGuard } from '../jwt-auth.guard';
import { AuthService } from '../auth.service';
import { Public } from '../public.decorator';
import { Roles } from '../roles.decorator';
import { UserRole } from '../auth.types';

class FakeHandler {
  method(): void {}
}

describe('JwtAuthGuard & RolesGuard', () => {
  let guard: JwtAuthGuard;
  let rolesGuard: RolesGuard;
  let mockAuth: { extractToken: jest.Mock; verifyToken: jest.Mock };

  beforeEach(async () => {
    mockAuth = {
      extractToken: jest.fn(),
      verifyToken: jest.fn(),
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JwtAuthGuard,
        RolesGuard,
        Reflector,
        { provide: AuthService, useValue: mockAuth },
      ],
    }).compile();
    guard = module.get<JwtAuthGuard>(JwtAuthGuard);
    rolesGuard = module.get<RolesGuard>(RolesGuard);
  });

  it('should be defined', () => {
    expect(guard).toBeDefined();
    expect(rolesGuard).toBeDefined();
  });

  it('@Public handler skips auth', async () => {
    const handler = function publicHandler() {};
    Public()(handler); // attach IS_PUBLIC metadata to the handler
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({}) }),
      getHandler: () => handler,
      getClass: () => FakeHandler,
    } as unknown as ExecutionContext;
    // Reflector.getAllAndOverride reads from the actual handler metadata
    const ok = await guard.canActivate(ctx);
    expect(ok).toBe(true);
    expect(mockAuth.extractToken).not.toHaveBeenCalled();
  });

  it('rejects when no cookie present', async () => {
    const handler = function noPublic() {};
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ cookies: {} }) }),
      getHandler: () => handler,
      getClass: () => FakeHandler,
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      message: 'Authentication required',
    });
  });

  it('attaches user when token verifies', async () => {
    const handler = function validHandler() {};
    const req: any = { cookies: { pprcv_token: 'good.jwt.token' } };
    const ctx = {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => handler,
      getClass: () => FakeHandler,
    } as unknown as ExecutionContext;
    mockAuth.extractToken.mockReturnValue('good.jwt.token');
    const fakeUser = { id: 1, role: UserRole.ADMIN };
    mockAuth.verifyToken.mockResolvedValue(fakeUser);
    const ok = await guard.canActivate(ctx);
    expect(ok).toBe(true);
    expect(req.user).toEqual(fakeUser);
  });

  it('rejects when token fails verification', async () => {
    const handler = function badHandler() {};
    const req: any = { cookies: { pprcv_token: 'bad.token' } };
    const ctx = {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => handler,
      getClass: () => FakeHandler,
    } as unknown as ExecutionContext;
    mockAuth.extractToken.mockReturnValue('bad.token');
    mockAuth.verifyToken.mockResolvedValue(null);
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      message: 'Session expired or invalid',
    });
  });

  it('RolesGuard passes when no @Roles metadata', () => {
    const handler = function noRolesHandler() {};
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ user: { role: UserRole.VOLUNTEER } }) }),
      getHandler: () => handler,
      getClass: () => FakeHandler,
    } as unknown as ExecutionContext;
    expect(rolesGuard.canActivate(ctx)).toBe(true);
  });

  it('RolesGuard rejects when role not in @Roles', () => {
    const handler = function adminOnlyHandler() {};
    Roles(UserRole.ADMIN)(handler);
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ user: { role: UserRole.VOLUNTEER } }) }),
      getHandler: () => handler,
      getClass: () => FakeHandler,
    } as unknown as ExecutionContext;
    expect(() => rolesGuard.canActivate(ctx)).toThrow();
  });

  it('RolesGuard accepts when role matches @Roles', () => {
    const handler = function adminAllowed() {};
    Roles(UserRole.ADMIN)(handler);
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ user: { role: UserRole.ADMIN } }) }),
      getHandler: () => handler,
      getClass: () => FakeHandler,
    } as unknown as ExecutionContext;
    expect(rolesGuard.canActivate(ctx)).toBe(true);
  });

  it('RolesGuard accepts QA when @Roles includes VOLUNTEER and QA', () => {
    const handler = function volunteerOrQaHandler() {};
    Roles(UserRole.VOLUNTEER, UserRole.QA)(handler);
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ user: { role: UserRole.QA } }) }),
      getHandler: () => handler,
      getClass: () => FakeHandler,
    } as unknown as ExecutionContext;
    expect(rolesGuard.canActivate(ctx)).toBe(true);
  });

  it('RolesGuard rejects QA when @Roles is VOLUNTEER only', () => {
    const handler = function volunteerOnlyHandler() {};
    Roles(UserRole.VOLUNTEER)(handler);
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ user: { role: UserRole.QA } }) }),
      getHandler: () => handler,
      getClass: () => FakeHandler,
    } as unknown as ExecutionContext;
    expect(() => rolesGuard.canActivate(ctx)).toThrow();
  });
});
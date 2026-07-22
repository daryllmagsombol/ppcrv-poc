jest.setTimeout(60_000);

import { Test, TestingModule } from '@nestjs/testing';
import { AuthController } from '../auth.controller';
import { AuthService } from '../auth.service';
import { UserRole } from '../auth.types';

describe('AuthController (mocked service)', () => {
  let controller: AuthController;
  let service: {
    login: jest.Mock;
    setAuthCookies: jest.Mock;
    clearAuthCookies: jest.Mock;
  };

  beforeEach(async () => {
    service = {
      login: jest.fn(),
      setAuthCookies: jest.fn(),
      clearAuthCookies: jest.fn(),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: service }],
    }).compile();
    controller = module.get<AuthController>(AuthController);
  });

  it('login delegates to service.login, sets cookies, returns user', async () => {
    const user = { id: 1, username: 'admin', role: UserRole.ADMIN };
    service.login.mockResolvedValue({ user, token: 'tok', session: 'sess' });

    const fakeRes = {} as any;
    const out = await controller.login({ username: 'admin', password: 'p' } as any, fakeRes);

    expect(service.login).toHaveBeenCalledWith('admin', 'p');
    expect(service.setAuthCookies).toHaveBeenCalledWith(fakeRes, 'tok', 'sess');
    expect(out).toEqual({ user });
  });

  it('logout clears cookies and returns loggedOut:true', async () => {
    const fakeRes = {} as any;
    const out = await controller.logout(fakeRes);
    expect(service.clearAuthCookies).toHaveBeenCalledWith(fakeRes);
    expect(out).toEqual({ loggedOut: true });
  });

  it('me returns req.user when present', async () => {
    const user = { id: 2, username: 'vol', role: UserRole.VOLUNTEER };
    const out = await controller.me({ user } as any);
    expect(out).toEqual(user);
  });

  it('me throws Unauthorized when no user attached', async () => {
    await expect(controller.me({} as any)).rejects.toMatchObject({
      message: 'Not authenticated',
    });
  });
});
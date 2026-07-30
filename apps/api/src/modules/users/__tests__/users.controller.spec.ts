jest.setTimeout(60_000);

import { Test, TestingModule } from '@nestjs/testing';
import { UsersService } from '../users.service';
import { UsersController } from '../users.controller';
import { UserRole } from '../../auth/auth.types';

describe('UsersController (mocked service)', () => {
  let controller: UsersController;
  let service: { listUsers: jest.Mock; createUser: jest.Mock; resetPassword: jest.Mock; toggleStatus: jest.Mock; appendAudit: jest.Mock };

  beforeEach(async () => {
    service = {
      listUsers: jest.fn(),
      createUser: jest.fn(),
      resetPassword: jest.fn(),
      toggleStatus: jest.fn(),
      appendAudit: jest.fn(),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [{ provide: UsersService, useValue: service }],
    }).compile();
    controller = module.get<UsersController>(UsersController);
  });

  const adminReq = { user: { id: 1, role: UserRole.ADMIN } } as any;

  it('GET /api/users delegates to service.listUsers', async () => {
    const mock = { rows: [], total: 0, page: 1, limit: 50, totalPages: 0 };
    service.listUsers.mockResolvedValue(mock);
    await expect(controller.list({})).resolves.toEqual(mock);
    expect(service.listUsers).toHaveBeenCalled();
  });

  it('POST creates user and appends audit log', async () => {
    const created = { id: 7, username: 'vol1', role: UserRole.VOLUNTEER };
    service.createUser.mockResolvedValue(created);
    service.appendAudit.mockResolvedValue(undefined);
    const res = await controller.create(
      {
        username: 'vol1',
        email: 'vol1@p.local',
        first_name: 'V',
        last_name: 'One',
        password: 'supersecret-123',
      },
      adminReq,
    );
    expect(res).toEqual(created);
    expect(service.createUser).toHaveBeenCalledTimes(1);
    expect(service.appendAudit).toHaveBeenCalledWith(1, 'CREATE_USER', 7, expect.stringContaining('username='));
  });

  it('PATCH /:id/reset-password delegates and audits', async () => {
    service.resetPassword.mockResolvedValue({ reset: true });
    service.appendAudit.mockResolvedValue(undefined);
    const res = await controller.resetPassword('7', { new_password: 'newpassword-456' }, adminReq);
    expect(res).toEqual({ reset: true });
    expect(service.resetPassword).toHaveBeenCalledWith(7, { new_password: 'newpassword-456' });
    expect(service.appendAudit).toHaveBeenCalledWith(1, 'RESET_PASSWORD', 7);
  });

  it('PATCH /:id/status delegates and audits ACTIVATE/DEACTIVATE', async () => {
    service.toggleStatus.mockResolvedValue({ is_active: false });
    service.appendAudit.mockResolvedValue(undefined);
    await controller.toggleStatus('7', { is_active: false }, adminReq);
    expect(service.toggleStatus).toHaveBeenCalledWith(7, { is_active: false });
    expect(service.appendAudit).toHaveBeenCalledWith(1, 'DEACTIVATE', 7);

    service.toggleStatus.mockResolvedValue({ is_active: true });
    await controller.toggleStatus('7', { is_active: true }, adminReq);
    expect(service.appendAudit).toHaveBeenLastCalledWith(1, 'ACTIVATE', 7);
  });

  it('rejects malformed id with BadRequestException', async () => {
    await expect(controller.resetPassword('abc', { new_password: 'newpassword-456' }, adminReq)).rejects.toThrow();
    await expect(controller.toggleStatus('xyz', { is_active: true }, adminReq)).rejects.toThrow();
  });
});
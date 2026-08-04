import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from '../auth.service';
import { PasswordHasher } from '../password-hasher';
import { JwtService } from '@nestjs/jwt';
import { TOKEN_COOKIE, SESSION_COOKIE } from '../auth.types';

describe('AuthService (unit — cookie methods)', () => {
  let auth: AuthService;

  beforeEach(async () => {
    const mockPool = { query: jest.fn().mockResolvedValue({ rows: [] }) };

    jest.doMock('pg', () => ({
      Pool: jest.fn(() => mockPool),
    }));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: JwtService, useValue: { signAsync: jest.fn(), verifyAsync: jest.fn() } },
        { provide: PasswordHasher, useValue: { hash: jest.fn(), verify: jest.fn() } },
      ],
    }).compile();

    auth = module.get<AuthService>(AuthService);
  });

  describe('setAuthCookies', () => {
    it('sets both TOKEN and SESSION cookies', () => {
      const res = { cookie: jest.fn() };

      auth.setAuthCookies(res, 'jwt-token', 'session-data');

      expect(res.cookie).toHaveBeenCalledTimes(2);
      expect(res.cookie).toHaveBeenCalledWith(
        TOKEN_COOKIE,
        'jwt-token',
        expect.objectContaining({ httpOnly: true }),
      );
      expect(res.cookie).toHaveBeenCalledWith(
        SESSION_COOKIE,
        'session-data',
        expect.objectContaining({ httpOnly: false }),
      );
    });

    it('does nothing when res has no cookie method', () => {
      const res = {} as any;

      expect(() => auth.setAuthCookies(res, 'token', 'session')).not.toThrow();
    });
  });

  describe('clearAuthCookies', () => {
    it('clears both TOKEN and SESSION cookies', () => {
      const res = { clearCookie: jest.fn() };

      auth.clearAuthCookies(res);

      expect(res.clearCookie).toHaveBeenCalledTimes(2);
      expect(res.clearCookie).toHaveBeenCalledWith(
        TOKEN_COOKIE,
        expect.objectContaining({ httpOnly: true }),
      );
      expect(res.clearCookie).toHaveBeenCalledWith(
        SESSION_COOKIE,
        expect.objectContaining({ httpOnly: false }),
      );
    });

    it('does nothing when res has no clearCookie method', () => {
      const res = {} as any;

      expect(() => auth.clearAuthCookies(res)).not.toThrow();
    });
  });

  describe('extractToken', () => {
    it('extracts token from cookies', () => {
      const req = { cookies: { [TOKEN_COOKIE]: 'my-jwt-token' } };

      const result = auth.extractToken(req);

      expect(result).toBe('my-jwt-token');
    });

    it('returns null when cookie is missing', () => {
      const req = { cookies: {} };

      const result = auth.extractToken(req);

      expect(result).toBeNull();
    });

    it('returns null when cookie is empty string', () => {
      const req = { cookies: { [TOKEN_COOKIE]: '' } };

      const result = auth.extractToken(req);

      expect(result).toBeNull();
    });

    it('returns null when req has no cookies', () => {
      const req = {} as any;

      const result = auth.extractToken(req);

      expect(result).toBeNull();
    });
  });
});

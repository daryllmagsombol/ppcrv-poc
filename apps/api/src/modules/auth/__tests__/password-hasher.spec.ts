import { Test, TestingModule } from '@nestjs/testing';
import { PasswordHasher } from '../password-hasher';
import { hash, verify } from '@node-rs/argon2';

jest.mock('@node-rs/argon2', () => ({
  hash: jest.fn().mockResolvedValue('hashed_string_$$$$$$$$$$$$'),
  verify: jest.fn().mockResolvedValue(true),
  Algorithm: { Argon2id: 2 },
}));

describe('PasswordHasher', () => {
  let hasher: PasswordHasher;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [PasswordHasher],
    }).compile();

    hasher = module.get<PasswordHasher>(PasswordHasher);
  });

  it('should be defined', () => {
    expect(hasher).toBeDefined();
  });

  it('hash calls argon2 hash with OWASP defaults', async () => {
    const result = await hasher.hash('supersecret');
    expect(hash).toHaveBeenCalledWith('supersecret', expect.objectContaining({
      algorithm: 2,
      m: 19456,
      t: 2,
      p: 1,
    }));
    expect(result).toBeDefined();
  });

  it('verify calls argon2 verify and returns true for valid password', async () => {
    const result = await hasher.verify('$argon2id$...', 'correct-password');
    expect(verify).toHaveBeenCalledWith('$argon2id$...', 'correct-password');
    expect(result).toBe(true);
  });

  it('verify returns false when argon2 verify throws (malformed hash)', async () => {
    (verify as jest.Mock).mockRejectedValue(new Error('Invalid hash'));
    const result = await hasher.verify('malformed-hash', 'anything');
    expect(result).toBe(false);
  });

  it('verify returns false when argon2 verify returns false', async () => {
    (verify as jest.Mock).mockResolvedValue(false);
    const result = await hasher.verify('$argon2id$...', 'wrong-password');
    expect(result).toBe(false);
  });
});

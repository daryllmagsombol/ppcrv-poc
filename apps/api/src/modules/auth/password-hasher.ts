import { Injectable } from '@nestjs/common';
import { hash, verify, Algorithm } from '@node-rs/argon2';

const HASH_OPTS = {
  algorithm: Algorithm.Argon2id,
  m: 19456, // memory cost (KiB) — OWASP default
  t: 2, // time cost (iterations) — OWASP default
  p: 1, // parallelism — OWASP default
};

@Injectable()
export class PasswordHasher {
  async hash(plaintext: string): Promise<string> {
    return hash(plaintext, HASH_OPTS);
  }

  async verify(stored: string, plaintext: string): Promise<boolean> {
    try {
      return await verify(stored, plaintext);
    } catch {
      // hash malformed / unsupported — treat as invalid
      return false;
    }
  }
}
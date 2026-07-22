import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PasswordHasher } from './password-hasher';
import { JwtAuthGuard, RolesGuard } from './jwt-auth.guard';
import { APP_GUARD } from '@nestjs/core';

function ensureJwtSecret(): string {
  const existing = process.env.JWT_SECRET;
  if (existing && existing.length >= 32) return existing;

  const generated = randomBytes(48).toString('base64url');

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'JWT_SECRET must be set to a value of at least 32 characters in production. ' +
        'Store it in AWS SSM Parameter Store / Secrets Manager and inject via the ECS task definition.',
    );
  }

  // In tests, never touch the filesystem — use an ephemeral secret for the process.
  if (process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID) {
    process.env.JWT_SECRET = generated;
    return generated;
  }

  // Dev convenience: persist the generated secret into apps/api/.env so it
  // stays stable across restarts (otherwise all sessions invalidate on reboot).
  const envPath = path.resolve(__dirname, '..', '..', '..', '.env');
  try {
    let contents = '';
    if (fs.existsSync(envPath)) contents = fs.readFileSync(envPath, 'utf-8');
    if (!/JWT_SECRET\s*=/.test(contents)) {
      const append = `\nJWT_SECRET=${generated}\n`;
      fs.appendFileSync(envPath, append);
      console.warn(
        `\n[AUTH] JWT_SECRET was missing — generated and saved a dev secret to ${envPath}.\n` +
          `Do NOT use this auto-generated secret in production.\n`,
      );
    }
    process.env.JWT_SECRET = generated;
    return generated;
  } catch {
    // Fallback: use the ephemeral value for this process only (sessions will not survive restart)
    process.env.JWT_SECRET = generated;
    console.warn(
      `\n[AUTH] JWT_SECRET is ephemeral for this process (could not write ${envPath}).\n`,
    );
    return generated;
  }
}

@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: ensureJwtSecret(),
        signOptions: { expiresIn: (process.env.JWT_EXPIRES_IN || '7d') as any },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordHasher,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [AuthService, PasswordHasher],
})
export class AuthModule {}
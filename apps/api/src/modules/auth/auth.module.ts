import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { randomBytes } from 'node:crypto';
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

  // Use an ephemeral secret for this process only.
  // Sessions will not survive restart — users must log in again.
  process.env.JWT_SECRET = generated;
  console.warn(
    '\n[AUTH] Generated an ephemeral JWT_SECRET for this process. ' +
      'All sessions will be invalidated on restart.\n',
  );
  return generated;
}

@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: ensureJwtSecret(),
        signOptions: { expiresIn: (process.env.JWT_EXPIRES_IN || '24h') as any },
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
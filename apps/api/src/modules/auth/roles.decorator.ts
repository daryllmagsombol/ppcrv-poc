import { SetMetadata } from '@nestjs/common';
import { UserRole } from './auth.types';

/**
 * Marks a handler/class as requiring one of the listed roles.
 * Combine with the global JwtAuthGuard (which authenticates) and the
 * RolesGuard (which enforces roles). Example: @Roles(UserRole.ADMIN)
 */
export const ROLES_KEY = 'roles';
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);
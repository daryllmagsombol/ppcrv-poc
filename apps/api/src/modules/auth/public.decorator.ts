import { SetMetadata } from '@nestjs/common';

/**
 * Opts a handler/class out of the global JwtAuthGuard. Use on /login
 * and other public endpoints.
 */
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
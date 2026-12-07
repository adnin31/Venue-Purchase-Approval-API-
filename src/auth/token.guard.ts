import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { AppException } from '../common/app-exception';
import { TOKENS } from './users';

/** Global guard: `Authorization: Bearer <token>` -> req.user, otherwise 401. */
@Injectable()
export class TokenGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    const match = /^Bearer\s+(\S+)\s*$/i.exec(req.headers?.authorization ?? '');
    const user = match ? TOKENS.get(match[1]) : undefined;
    if (!user) throw new AppException(401, 'UNAUTHORIZED', 'Missing or invalid bearer token');
    req.user = user;
    return true;
  }
}

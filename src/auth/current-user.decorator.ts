import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { AuthUser } from './users';

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest().user,
);

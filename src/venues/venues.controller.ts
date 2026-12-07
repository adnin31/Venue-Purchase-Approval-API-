import { Controller, Get, Param } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthUser } from '../auth/users';
import { VenuesService } from './venues.service';

@Controller('venues')
export class VenuesController {
  constructor(private readonly service: VenuesService) {}

  @Get(':venueId/summary')
  summary(@CurrentUser() user: AuthUser, @Param('venueId') venueId: string) {
    return this.service.summary(user, venueId);
  }
}

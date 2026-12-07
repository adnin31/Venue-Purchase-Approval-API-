import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TokenGuard } from './auth/token.guard';
import { DatabaseModule } from './db/database.module';
import { RequestsModule } from './requests/requests.module';
import { VenuesModule } from './venues/venues.module';

@Module({
  imports: [DatabaseModule, RequestsModule, VenuesModule],
  providers: [{ provide: APP_GUARD, useClass: TokenGuard }],
})
export class AppModule {}

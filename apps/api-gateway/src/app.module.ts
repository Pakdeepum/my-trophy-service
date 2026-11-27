import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { GetTcpEndpoint } from '@app/common';
import { serviceClients } from '@app/contracts';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),

    // TCP clients are built in factories so they read env after .env is loaded
    ClientsModule.registerAsync([
      {
        name: serviceClients.project,
        useFactory: () => ({
          transport: Transport.TCP,
          options: GetTcpEndpoint('PROJECT'),
        }),
      },
      {
        name: serviceClients.terrain,
        useFactory: () => ({
          transport: Transport.TCP,
          options: GetTcpEndpoint('TERRAIN'),
        }),
      },
      {
        name: serviceClients.model,
        useFactory: () => ({
          transport: Transport.TCP,
          options: GetTcpEndpoint('MODEL'),
        }),
      },
    ]),
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}

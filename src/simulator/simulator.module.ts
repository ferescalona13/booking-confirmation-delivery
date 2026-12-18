import { Module } from '@nestjs/common';
import { GuestDeviceSimulator } from './guest-device.simulator.js';
import { SimulatorController } from './simulator.controller.js';

/**
 * Simulated guest phones, served by the same process for an easy demo. It
 * only talks to the API over HTTP (webhook in, ack out), exactly as a real
 * device would, so it could move to its own process unchanged.
 */
@Module({
  controllers: [SimulatorController],
  providers: [GuestDeviceSimulator],
  exports: [GuestDeviceSimulator],
})
export class SimulatorModule {}

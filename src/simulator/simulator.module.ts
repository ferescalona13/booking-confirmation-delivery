import { Module } from '@nestjs/common';
import { GuestDeviceSimulator } from './guest-device.simulator.js';
import { SimulatorController } from './simulator.controller.js';

/**
 * Simulated guest devices (push), SMS gateway, email provider and inboxes, served by the same
 * process for an easy demo. It only talks to the API over HTTP (message in,
 * ack out), exactly as real providers would, so it could move to its own
 * process unchanged.
 */
@Module({
  controllers: [SimulatorController],
  providers: [GuestDeviceSimulator],
  exports: [GuestDeviceSimulator],
})
export class SimulatorModule {}

import { Logger } from '@nestjs/common';

// Keep test output readable: the app's logs are for running it, not for tests.
Logger.overrideLogger(false);

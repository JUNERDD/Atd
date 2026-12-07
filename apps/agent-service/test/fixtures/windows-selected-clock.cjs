const { mock } = require('node:test');

const now = Number(process.env.ATD_TEST_WORKER_CLOCK_MS);
if (!Number.isSafeInteger(now) || typeof process.send !== 'function')
  throw new Error('Selected-worker fixture needs a clock baseline and IPC.');

mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
process.on('message', ({ advance }) => {
  mock.timers.tick(advance);
  process.send({ now: Date.now() });
});
process.send({ now: Date.now() });
process.channel.unref();

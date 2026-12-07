const fs = require('node:fs');
const path = require('node:path');

module.exports = {
  api: {
    echo(input) {
      const outside = path.resolve('..', 'escaped');
      if (!process.permission.has('fs.write', outside)) {
        throw new Error('The fixture file must reach the kernel permission check.');
      }
      let permission = 'allowed';
      try {
        fs.writeFileSync(outside, 'sandbox fixture');
      } catch (error) {
        permission = error.code;
      }
      return { input, pid: process.pid, guardian: process.ppid, permission };
    },
  },
  onStart() {
    fs.writeFileSync('started', 'ready');
    console.log('stdout 世界');
    console.error('stderr 世界');
  },
  onStop(_context, reason) {
    fs.writeFileSync('stopped', reason);
  },
};

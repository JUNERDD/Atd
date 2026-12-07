import '@atd/app-kit/windows-broker';
import { enableCompileCache } from 'node:module';
import { ensureDevAddons } from './ensure-dev-addons.mjs';
import { ensureWindowsHelper } from '../../../scripts/ensure-windows-helper.mjs';

// Enable before loading the service graph so restarts can reuse its compiled modules.
enableCompileCache();
ensureWindowsHelper();
await ensureDevAddons();
await import('../dist/cli.js');

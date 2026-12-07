import { rm } from 'node:fs/promises';
import { releaseLock } from '../dist/config.js';
import { servicePaths } from '../dist/storage.js';

export async function removeTestServiceDir(dir: string): Promise<void> {
  await releaseLock(servicePaths(dir));
  await rm(dir, { recursive: true, force: true });
}

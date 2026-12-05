/**
 * `@atd/app-kit/plugin`: what a plugin runtime's entry imports. The context itself comes from the
 * runtime at call time; this module is the `definePlugin` mark and the types, including what each
 * kind of function receives and must answer (`handlers.ts`), and `window.atd` of the plugin's
 * embedded surfaces with how surfaces are declared, built and hosted (`surface.ts`).
 */
export { definePlugin } from './define.ts';
export type * from './types.ts';
export type * from './handlers.ts';
export type * from './capabilities.ts';
export type * from './surface.ts';
export type { AppFiles, AppLog, FileEntry, KeyValueStore, StreamHandle } from '../server/types.ts';

import type { ExtensionFrameBody } from '../channel/protocol.ts';

const STATES = new Map<string, { cat: string; msg: string }>([
  ['hello_failed', { cat: 'native', msg: 'Could not prepare the native host handshake' }],
  ['connect_failed', { cat: 'native', msg: 'Could not connect to the native host' }],
  ['send_failed', { cat: 'native', msg: 'Could not send to the native host' }],
  ['restore_failed', { cat: 'boot', msg: 'Could not restore extension state' }],
  ['invalid_pairing', { cat: 'storage', msg: 'Ignored invalid pairing state' }],
  ['invalid_installation_id', { cat: 'storage', msg: 'Ignored an invalid installation identity' }],
  ['chunk_dropped', { cat: 'frames', msg: 'Dropped an invalid native message chunk group' }],
  ['chunk_oversize', { cat: 'frames', msg: 'Dropped an oversized native message chunk group' }],
  ['invalid_chunk', { cat: 'frames', msg: 'Dropped an invalid native message chunk' }],
  ['invalid_json', { cat: 'frames', msg: 'Dropped invalid native JSON' }],
  ['nested_chunk', { cat: 'frames', msg: 'Dropped an invalid nested native message chunk' }],
  ['invalid_frame', { cat: 'frames', msg: 'Dropped an invalid native frame' }],
]);

type Batch = ExtensionFrameBody<'diag.batch'>;

/** Personal browser diagnostics forward only fixed operational states, including after restore. */
export function windowsDiagnostics(frame: Batch): Batch | undefined {
  const extTs = new Date().toISOString();
  const entries = frame.entries.flatMap(({ seq, surface, level, cat, code }) => {
    if (surface !== 'background' || code === undefined) return [];
    const known = STATES.get(code);
    if (known?.cat !== cat) return [];
    return [{ seq, extTs, surface, level, code, ...known }];
  });
  if (entries.length !== 0) return { t: 'diag.batch', entries };
}

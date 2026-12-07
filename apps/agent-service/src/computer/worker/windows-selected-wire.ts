const SOCKET = /^ws:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/devtools\/browser\/[a-f0-9]{64}$/u;
const DOCUMENT = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const REFUSED = 'The selected page could not be captured.';
const MAX_JPEG_BYTES = 1_240_000;
export const MAX_RESPONSE_BYTES = 1_700_000;
export const MAX_COMMAND_BYTES = 256;
export const MAX_GRANT_MS = 5_000;
export const MAX_WORK_MS = 8_000;

type Direction = 'up' | 'down' | 'left' | 'right';
type ScrollResult = 'moved' | 'boundary' | 'refused';

export type SelectedCommand =
  | { id: 1; method: 'Page.captureScreenshot'; params: Record<string, never> }
  | {
      id: 1;
      method: 'Atd.scrollSelected';
      params: { direction: Direction; document: string; deadline: number };
    };

export type SelectedResponse =
  | { id: 1; result: { data: string; document: string } | { scroll: ScrollResult } }
  | { id: 1; error: { code: -32000; message: typeof REFUSED } };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function documentId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && DOCUMENT.test(value);
}

export function selectedSocket(value: string | undefined): { url: string; port: number } {
  const match = value?.match(SOCKET);
  const port = Number(match?.[1]);
  if (value === undefined || match?.[0] !== value || !Number.isSafeInteger(port) || port > 65_535)
    throw new Error('Invalid selected connection');
  return { url: value, port };
}

export function commandOf(bytes: Uint8Array): SelectedCommand {
  const frame: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!record(frame) || Object.keys(frame).length !== 3 || frame.id !== 1 || !record(frame.params))
    throw new Error('Invalid selected command');
  const params = frame.params;
  if (frame.method === 'Page.captureScreenshot' && Object.keys(params).length === 0)
    return { id: 1, method: frame.method, params: {} };
  const { direction, document, deadline } = params;
  if (
    frame.method === 'Atd.scrollSelected' &&
    Object.keys(params).length === 3 &&
    (direction === 'up' || direction === 'down' || direction === 'left' || direction === 'right') &&
    documentId(document) &&
    typeof deadline === 'number' &&
    Number.isSafeInteger(deadline)
  ) {
    const ttl = deadline - Date.now();
    if (ttl > 0 && ttl <= MAX_GRANT_MS)
      return { id: 1, method: frame.method, params: { direction, document, deadline } };
  }
  throw new Error('Invalid or expired selected command');
}

function jpeg(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_JPEG_BYTES / 3) * 4) return false;
  const bytes = Buffer.from(value, 'base64');
  return (
    bytes.length >= 4 &&
    bytes.length <= MAX_JPEG_BYTES &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes.at(-2) === 0xff &&
    bytes.at(-1) === 0xd9 &&
    bytes.toString('base64') === value
  );
}

export function responseOf(bytes: Buffer, command: SelectedCommand): SelectedResponse {
  if (bytes.length > MAX_RESPONSE_BYTES) throw new Error('Selected response too large');
  const frame: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (record(frame) && Object.keys(frame).length === 2 && frame.id === 1) {
    const { error, result } = frame;
    if (
      record(error) &&
      Object.keys(error).length === 2 &&
      error.code === -32000 &&
      error.message === REFUSED
    )
      return { id: 1, error: { code: -32000, message: REFUSED } };
    if (record(result)) {
      if (command.method === 'Page.captureScreenshot') {
        const { data, document } = result;
        if (Object.keys(result).length === 2 && jpeg(data) && documentId(document))
          return { id: 1, result: { data, document } };
      } else {
        const { scroll } = result;
        if (
          Object.keys(result).length === 1 &&
          (scroll === 'moved' || scroll === 'boundary' || scroll === 'refused')
        )
          return { id: 1, result: { scroll } };
      }
    }
  }
  throw new Error('Invalid selected response');
}

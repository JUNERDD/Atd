import { describeFailure, describeFile } from './describe.js';
import type { Format } from './formats.js';
import { IMAGE_HEADER_BYTES, oversizeNote } from './image-size.js';
import { failureReason } from './jobs.js';
import type { LoaderDeps, LoadedFile } from './loader.js';
import { sipsJpeg } from './macos-tools.js';
import { windowsJpeg } from './windows-helper.js';

/** An image models do not take, converted to a JPEG of the same size. */
export async function convertImage(
  bytes: Uint8Array,
  id: string,
  format: Format,
  deps: LoaderDeps,
  signal?: AbortSignal,
): Promise<LoadedFile> {
  let jpeg: Uint8Array;
  try {
    jpeg = await (deps.platform === 'win32' ? windowsJpeg : sipsJpeg)(bytes, id, deps.run, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    return {
      kind: 'text',
      failed: true,
      text: describeFailure(
        format,
        `could not convert it for image input: ${failureReason(error)}`,
      ),
    };
  }
  const oversize = oversizeNote('jpeg', jpeg.subarray(0, IMAGE_HEADER_BYTES));
  if (oversize)
    return { kind: 'text', text: describeFile(format, bytes.byteLength, undefined, [oversize]) };
  return { kind: 'image', mime: 'image/jpeg', bytes: jpeg, convertedFrom: id.toUpperCase() };
}

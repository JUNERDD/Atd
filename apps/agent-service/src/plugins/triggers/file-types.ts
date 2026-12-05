/**
 * The media types a `fileOpen` trigger's uniform type identifiers stand for (C26). Attachments
 * carry media types, not UTIs, so the service maps each declared UTI to an exact type or a
 * `type/*` family. A UTI outside this table is not guessed at: the trigger leaves it out and the
 * plugin gets a diagnostic. Abstract UTIs that cover every file (`public.data`, `public.item`)
 * have no family and are not mapped either.
 */
const UTI_MEDIA_TYPES: ReadonlyMap<string, readonly string[]> = new Map([
  // Families.
  ['public.image', ['image/*']],
  ['public.audio', ['audio/*']],
  ['public.audiovisual-content', ['audio/*', 'video/*']],
  ['public.movie', ['video/*']],
  ['public.video', ['video/*']],
  ['public.text', ['text/*']],
  // Text and documents.
  ['public.plain-text', ['text/plain']],
  ['public.utf8-plain-text', ['text/plain']],
  ['public.utf16-plain-text', ['text/plain']],
  ['public.html', ['text/html']],
  ['public.xml', ['application/xml', 'text/xml']],
  ['public.json', ['application/json']],
  ['public.yaml', ['application/yaml', 'text/yaml']],
  ['public.comma-separated-values-text', ['text/csv']],
  ['public.tab-separated-values-text', ['text/tab-separated-values']],
  ['net.daringfireball.markdown', ['text/markdown']],
  ['public.rtf', ['application/rtf', 'text/rtf']],
  ['com.adobe.pdf', ['application/pdf']],
  ['com.microsoft.word.doc', ['application/msword']],
  [
    'org.openxmlformats.wordprocessingml.document',
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ],
  ['com.microsoft.excel.xls', ['application/vnd.ms-excel']],
  [
    'org.openxmlformats.spreadsheetml.sheet',
    ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ],
  ['com.microsoft.powerpoint.ppt', ['application/vnd.ms-powerpoint']],
  [
    'org.openxmlformats.presentationml.presentation',
    ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ],
  ['public.zip-archive', ['application/zip']],
  // Images.
  ['public.png', ['image/png']],
  ['public.jpeg', ['image/jpeg']],
  ['com.compuserve.gif', ['image/gif']],
  ['public.heic', ['image/heic']],
  ['public.heif', ['image/heif']],
  ['public.tiff', ['image/tiff']],
  ['org.webmproject.webp', ['image/webp']],
  ['public.svg-image', ['image/svg+xml']],
  ['com.microsoft.bmp', ['image/bmp']],
  // Audio and video.
  ['public.mp3', ['audio/mpeg']],
  ['public.mpeg-4-audio', ['audio/mp4']],
  ['com.microsoft.waveform-audio', ['audio/wav']],
  ['public.aiff-audio', ['audio/aiff']],
  ['public.mpeg-4', ['video/mp4']],
  ['com.apple.quicktime-movie', ['video/quicktime']],
]);

/** A trigger's declared UTIs as media types, and the UTIs the table does not know. */
export function mediaTypesOf(types: readonly string[]): {
  mimeTypes: string[];
  unmapped: string[];
} {
  const mimeTypes = new Set<string>();
  const unmapped: string[] = [];
  for (const type of types) {
    const mapped = UTI_MEDIA_TYPES.get(type.toLowerCase());
    if (mapped) for (const mime of mapped) mimeTypes.add(mime);
    else unmapped.push(type);
  }
  return { mimeTypes: [...mimeTypes], unmapped };
}

/** Whether a file of media type `mime` is one `accepted` names, exactly or by its family. */
export function acceptsMediaType(accepted: readonly string[], mime: string): boolean {
  const bare = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  const family = `${bare.split('/')[0] ?? ''}/*`;
  return accepted.some((type) => type === bare || type === family);
}

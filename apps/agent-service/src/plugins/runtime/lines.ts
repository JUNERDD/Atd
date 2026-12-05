/**
 * Calls `onLine` for each non-empty line of a child's output stream, each cut at 16,000
 * characters. A line that never ends keeps only its last 16,000 characters buffered.
 */
export function forEachLine(
  stream: NodeJS.ReadableStream | null,
  onLine: (line: string) => void,
): void {
  if (!stream) return;
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trimEnd();
      buffer = buffer.slice(newline + 1);
      if (line) onLine(line.slice(0, 16000));
      newline = buffer.indexOf('\n');
    }
    if (buffer.length > 64 * 1024) buffer = buffer.slice(-16000);
  });
}

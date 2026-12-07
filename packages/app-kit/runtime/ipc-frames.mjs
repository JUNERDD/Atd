// @ts-check

/**
 * Reads UTF-8 JSON lines from chunks without repeatedly copying an incomplete frame.
 * @param {number} limit
 * @param {(message: unknown) => void} receive
 */
export function readJsonFrames(limit, receive) {
  let buffer = Buffer.alloc(0);
  let used = 0;
  return (/** @type {Buffer} */ chunk) => {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      if (used + end - start > limit) throw new Error('The runtime IPC message exceeds 4 MiB.');
      if (used + end - start > buffer.length) {
        const size = Math.min(limit, Math.max(buffer.length * 2, used + end - start, 4096));
        const expanded = Buffer.allocUnsafe(size);
        buffer.copy(expanded, 0, 0, used);
        buffer = expanded;
      }
      chunk.copy(buffer, used, start, end);
      used += end - start;
      if (newline === -1) return;
      const message = JSON.parse(buffer.toString('utf8', 0, used));
      used = 0;
      receive(message);
      start = end + 1;
    }
  };
}

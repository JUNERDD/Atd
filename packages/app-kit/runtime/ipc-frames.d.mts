export function readJsonFrames(
  limit: number,
  receive: (message: unknown) => void,
): (chunk: Buffer) => void;

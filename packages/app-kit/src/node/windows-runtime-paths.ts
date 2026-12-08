import { stripWindowsNamespace } from '@atd/agent-contracts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInside, relativeInside } from './toolchain.js';

interface WindowsRuntimePath {
  path: string;
  /** Volume serial and 64-bit NTFS file ID for each component, including the drive root. */
  identities: readonly (readonly [number, string] | null)[];
}

export interface WindowsRuntimePaths {
  code: WindowsRuntimePath;
  entry: WindowsRuntimePath;
  data: WindowsRuntimePath;
}

function hostAnchors(extra: readonly (string | undefined)[] = []): string[] {
  const candidates = [
    process.env.AI_AGENT_DATA_DIR,
    process.env.LOCALAPPDATA,
    process.env.USERPROFILE,
    process.env.TEMP,
    process.env.TMP,
    os.homedir(),
    os.tmpdir(),
    ...extra,
  ];
  const resolved: string[] = [];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (!trimmed || !path.isAbsolute(trimmed)) continue;
    const normalized = path.resolve(trimmed);
    if (path.dirname(normalized) !== normalized) resolved.push(normalized);
  }
  return resolved;
}

function canonicalizeAnchor(anchor: string): string | undefined {
  const suffix: string[] = [];
  for (let current = anchor; ;) {
    try {
      const real = stripWindowsNamespace(fs.realpathSync.native(current));
      return suffix.length === 0 ? real : path.join(real, ...suffix.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return undefined;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Canonicalizes the deepest host or explicit service root anchor strictly above `target` (such as
 * a redirected `%LOCALAPPDATA%`, Dev Drive mount, or 8.3 `%TEMP%` prefix) while keeping store-owned
 * subdirectories (`apps/`, `plugins/`, revisions, and data) un-collapsed for non-reparse `observe`.
 */
export function canonicalizeRuntimeBase(
  target: string,
  anchors: readonly string[],
  boundary: string = target,
): string {
  let bestAnchor: string | undefined;
  let bestRel: string | undefined;
  let bestDepth = -1;
  for (const anchor of anchors) {
    const boundaryRel = relativeInside(boundary, anchor);
    if (!boundaryRel) continue;
    const rel = relativeInside(target, anchor);
    if (!rel) continue;
    const depth = anchor.split(path.sep).length;
    if (depth > bestDepth || (depth === bestDepth && anchor.length > (bestAnchor?.length ?? 0))) {
      bestAnchor = anchor;
      bestRel = rel;
      bestDepth = depth;
    }
  }
  if (!bestAnchor || !bestRel) return target;
  const canonical = canonicalizeAnchor(bestAnchor);
  return canonical ? path.join(canonical, bestRel) : target;
}

export function canonicalizeWindowsPluginDataDir(directory: string, serviceRoot?: string): string {
  const resolved = path.resolve(directory);
  return canonicalizeRuntimeBase(
    resolved,
    hostAnchors(serviceRoot ? [serviceRoot] : []),
    path.dirname(resolved),
  );
}

function observe(absolute: string, kind: 'code' | 'entry' | 'data'): WindowsRuntimePath {
  const root = path.parse(absolute).root;
  const segments = absolute.slice(root.length).split(path.sep);
  let current = root;
  let missing = false;
  const identities = ['', ...segments].map((segment, index) => {
    current = path.join(current, segment);
    if (missing) return null;
    const stat = fs.lstatSync(path.toNamespacedPath(current), {
      bigint: true,
      throwIfNoEntry: false,
    });
    if (!stat && kind === 'data' && index !== 0) {
      missing = true;
      return null;
    }
    const directory = kind !== 'entry' || index < segments.length;
    if (!(directory ? stat?.isDirectory() : stat?.isFile()) || !stat?.ino) {
      throw new Error(`Windows runtime ${kind} path is missing or redirects at ${current}.`);
    }
    // Node's Windows stat uses the low 32 bits of the volume serial and NTFS's file index.
    return [Number(BigInt.asUintN(32, stat.dev)), BigInt.asUintN(64, stat.ino).toString()] as const;
  });
  return { path: absolute, identities };
}

function resolveEntryPath(code: string, entry: string, anchors: readonly string[]): string {
  if (path.isAbsolute(entry) || /^[a-z]:/i.test(entry)) {
    throw new Error(`${entry} leads outside ${code}.`);
  }
  const parts = entry.split(/[\\/]+/).filter((part) => part.length > 0 && part !== '.');
  if (parts.length === 0) throw new Error(`${entry} leads outside ${code}.`);
  let current = code;
  let hops = 0;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part === '..') {
      current = path.dirname(current);
      if (!isInside(current, code)) throw new Error(`${entry} leads outside ${code}.`);
      continue;
    }
    const next = path.join(current, part);
    const isLast = index === parts.length - 1;
    let candidate = next;
    let stat = fs.lstatSync(path.toNamespacedPath(candidate), {
      bigint: true,
      throwIfNoEntry: false,
    });
    if (!stat) {
      throw new Error(`Windows runtime entry path is missing or redirects at ${candidate}.`);
    }
    while (!isLast && stat.isSymbolicLink()) {
      hops += 1;
      if (hops > 16) {
        throw new Error(`Windows runtime entry path is missing or redirects at ${candidate}.`);
      }
      const raw = stripWindowsNamespace(fs.readlinkSync(candidate));
      const hop = canonicalizeRuntimeBase(path.resolve(path.dirname(candidate), raw), anchors);
      if (!relativeInside(hop, code)) {
        throw new Error(`${entry} leads outside ${code}.`);
      }
      candidate = hop;
      stat = fs.lstatSync(path.toNamespacedPath(candidate), {
        bigint: true,
        throwIfNoEntry: false,
      });
      if (!stat) {
        throw new Error(`Windows runtime entry path is missing or redirects at ${next}.`);
      }
    }
    if (!isLast && candidate !== next) {
      let realTarget: string;
      try {
        realTarget = stripWindowsNamespace(fs.realpathSync.native(candidate));
      } catch {
        throw new Error(`Windows runtime entry path is missing or redirects at ${next}.`);
      }
      if (!relativeInside(realTarget, code)) {
        throw new Error(`${entry} leads outside ${code}.`);
      }
      current = realTarget;
    } else {
      current = candidate;
    }
  }
  if (!relativeInside(current, code)) {
    throw new Error(`${entry} leads outside ${code}.`);
  }
  return current;
}

/** Preserve the store's authorized names and witness the components before handing off to native. */
export function windowsRuntimePaths(
  versionDir: string,
  entry: string,
  dataDir: string,
  serviceRoot?: string,
): WindowsRuntimePaths {
  const rawCode = path.resolve(versionDir);
  const rawData = path.resolve(dataDir);
  const anchors = hostAnchors(serviceRoot ? [serviceRoot] : []);
  const code = canonicalizeRuntimeBase(rawCode, anchors);
  if (!relativeInside(path.resolve(code, entry), code)) {
    throw new Error(`${entry} leads outside ${code}.`);
  }
  const observedCode = observe(code, 'code');
  const resolvedEntry = resolveEntryPath(code, entry, anchors);
  const data = canonicalizeRuntimeBase(rawData, anchors);
  return {
    code: observedCode,
    entry: observe(resolvedEntry, 'entry'),
    data: observe(data, 'data'),
  };
}

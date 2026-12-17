import {
  Facet,
  StateEffect,
  StateField,
  type EditorState,
  type Text,
  type Transaction,
} from '@codemirror/state';
import { deserialize, serialize, type Chip, type ComposerDraft, type DraftSegment } from './draft';

/**
 * The editor document stores each chip as one opaque token, `\uE000<id>\uE001`, built from
 * private-use characters that pasted or typed text never carries (the clipboard filter strips
 * them). Chip data lives in `chipTable` under the id, so undo, redo and copy only move text.
 */
const OPEN = '\uE000';
const CLOSE = '\uE001';
const TOKEN = /\uE000([0-9a-z]+)\uE001/g;
export const SENTINELS = /[\uE000\uE001]/g;

export interface ChipEntry {
  id: string;
  chip: Chip;
}

let lastId = 0;

/** Registers a chip under a fresh id; ids stay unique for the renderer's lifetime. */
export function chipEntry(chip: Chip): ChipEntry {
  lastId += 1;
  return { id: lastId.toString(36), chip };
}

export function tokenOf(id: string): string {
  return `${OPEN}${id}${CLOSE}`;
}

export const addChips = StateEffect.define<readonly ChipEntry[]>();

const MAX_CHIP_TABLE_ENTRIES = 256;
const RETIRED_CHIP_CAP = 128;

/**
 * Chip data by token id. Active document tokens and recent deleted tokens are kept so undo can
 * restore a deleted chip without allowing an unbounded Map across long editing sessions.
 */
export const chipTable = StateField.define<ReadonlyMap<string, Chip>>({
  create: () => new Map(),
  update(table, transaction) {
    let added: Map<string, Chip> | null = null;
    for (const effect of transaction.effects) {
      if (!effect.is(addChips)) continue;
      added ??= new Map(table);
      for (const { id, chip } of effect.value) added.set(id, chip);
    }
    const next = added ?? table;
    if (next.size <= MAX_CHIP_TABLE_ENTRIES) return next;
    const live = new Set<string>();
    for (const match of transaction.state.doc.toString().matchAll(TOKEN)) {
      const id = match[1];
      if (id) live.add(id);
    }
    let retired = next.size - live.size;
    if (retired <= RETIRED_CHIP_CAP) return next;
    const pruned = added ?? new Map(next);
    for (const id of pruned.keys()) {
      if (retired <= RETIRED_CHIP_CAP) break;
      if (live.has(id)) continue;
      pruned.delete(id);
      retired -= 1;
    }
    return pruned;
  },
});

/** Each known token in `text`, in document order. */
export function* chipTokens(text: string, table: ReadonlyMap<string, Chip>) {
  for (const match of text.matchAll(TOKEN)) {
    const id = match[1] ?? '';
    const chip = table.get(id);
    if (chip) yield { from: match.index, to: match.index + match[0].length, id, chip };
  }
}

/** Document text plus chip entries for a draft, used to build a fresh editor state. */
export function draftDocument(draft: ComposerDraft): { doc: string; entries: ChipEntry[] } {
  let doc = '';
  const entries: ChipEntry[] = [];
  for (const segment of deserialize(draft)) {
    if (typeof segment === 'string') {
      doc += segment.replace(SENTINELS, '');
      continue;
    }
    const entry = chipEntry(segment);
    entries.push(entry);
    doc += tokenOf(entry.id);
  }
  return { doc, entries };
}

/** Draft segments of document text; unknown tokens and stray sentinels are dropped. */
function segmentsOf(text: string, table: ReadonlyMap<string, Chip>): DraftSegment[] {
  const segments: DraftSegment[] = [];
  let at = 0;
  for (const { from, to, chip } of chipTokens(text, table)) {
    if (from > at) segments.push(text.slice(at, from).replace(SENTINELS, ''));
    segments.push(chip);
    at = to;
  }
  if (at < text.length) segments.push(text.slice(at).replace(SENTINELS, ''));
  return segments;
}

/** The serialized draft of an editor state. */
export function editorDraft(state: EditorState, doc = state.doc): ComposerDraft {
  return serialize(segmentsOf(doc.toString(), state.field(chipTable)));
}

/** Writes document segments as the text the editor stands for. */
export type SegmentWriter = (segments: readonly DraftSegment[]) => string;

/**
 * The text form of this editor's content, which copying and the length limit read: the composer's
 * serialized draft text unless the editor provides its own (command instructions write each chip
 * as its instruction token).
 */
export const segmentText = Facet.define<SegmentWriter, SegmentWriter>({
  combine: (values) => values[0] ?? ((segments) => serialize(segments).text),
});

/** Document text with every token written as its chip's text. */
export function plainText(text: string, table: ReadonlyMap<string, Chip>, write: SegmentWriter) {
  return write(segmentsOf(text, table));
}

export function hasToken(text: string): boolean {
  return text.includes(OPEN);
}

/** The chip table after a transaction, computing the new state only when chips were added. */
export function tableAfter(transaction: Transaction): ReadonlyMap<string, Chip> {
  return transaction.effects.some((effect) => effect.is(addChips))
    ? transaction.state.field(chipTable)
    : transaction.startState.field(chipTable);
}

/** Serialized length of `doc` between `from` and `to`, which is what the IPC limits count. */
export function serializedLength(
  doc: Text,
  table: ReadonlyMap<string, Chip>,
  write: SegmentWriter,
  from = 0,
  to = doc.length,
): number {
  return plainText(doc.sliceString(from, to), table, write).length;
}

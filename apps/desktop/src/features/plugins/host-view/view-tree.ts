import {
  checkHostViewLimits,
  type HostViewItem,
  type HostViewNode,
  type HostViewPatchOp,
  type HostViewSection,
  type HostViewTree,
} from '@atd/agent-contracts';

/** A list or grid: the nodes that hold sections, which patches change. */
export type CollectionNode = Extract<HostViewNode, { type: 'list' | 'grid' }>;

export function isCollection(node: HostViewNode): node is CollectionNode {
  return node.type === 'list' || node.type === 'grid';
}

/** Inserts `added` before the entry with id `before`, else at the end, replacing same-id ones. */
function upsert<T extends { id: string }>(
  list: readonly T[],
  added: readonly T[],
  before?: string,
) {
  const ids = new Set(added.map((entry) => entry.id));
  const kept = list.filter((entry) => !ids.has(entry.id));
  const at = before === undefined ? -1 : kept.findIndex((entry) => entry.id === before);
  return at < 0 ? [...kept, ...added] : [...kept.slice(0, at), ...added, ...kept.slice(at)];
}

function patchSections(
  sections: readonly HostViewSection[],
  op: HostViewPatchOp,
): HostViewSection[] {
  switch (op.op) {
    case 'upsertItems': {
      const known = sections.some((section) => section.id === op.section);
      const target = known ? sections : [...sections, { id: op.section, items: [] }];
      return target.map((section) =>
        section.id === op.section
          ? { ...section, items: upsert(section.items, op.items, op.before) }
          : section,
      );
    }
    case 'removeItems': {
      const ids = new Set(op.ids);
      return sections.map((section) => ({
        ...section,
        items: section.items.filter((item) => !ids.has(item.id)),
      }));
    }
    case 'upsertSection':
      return upsert(sections, [op.section], op.before);
    case 'removeSection':
      return sections.filter((section) => section.id !== op.id);
    case 'setLoading':
      return [...sections];
  }
}

/**
 * The tree after a patch, or why it cannot take one: a patch changes only a list or grid, and the
 * patched tree must still keep the node limit the service checks for whole trees.
 */
export function patchedTree(
  tree: HostViewTree,
  ops: readonly HostViewPatchOp[],
): HostViewTree | 'invalid' | 'nodes' {
  const node = tree.node;
  if (!isCollection(node)) return 'invalid';
  let sections: HostViewSection[] = node.sections;
  let loading = node.loading;
  for (const op of ops) {
    sections = patchSections(sections, op);
    if (op.op === 'setLoading') loading = op.loading;
  }
  const { loading: _previous, ...rest } = node;
  const next: HostViewTree = {
    ...tree,
    node: { ...rest, sections, ...(loading === undefined ? {} : { loading }) },
  };
  const failure = checkHostViewLimits({ kind: 'tree', tree: next });
  return failure?.reason === 'nodes' ? 'nodes' : next;
}

const words = (text: string) => text.toLocaleLowerCase();

function matches(item: HostViewItem, terms: readonly string[]): boolean {
  const haystack = words([item.title, item.subtitle ?? '', ...(item.keywords ?? [])].join(' '));
  return terms.every((term) => haystack.includes(term));
}

/**
 * Host filtering of a list or grid as the user types: items whose title, subtitle or keywords
 * hold every word of `query`, in their order; sections left empty drop out. A collection the
 * plugin filters (`filtering: 'plugin'`) is shown as it answered.
 */
export function filteredSections(node: CollectionNode, query: string): HostViewSection[] {
  const terms = words(query).split(/\s+/).filter(Boolean);
  if (node.filtering === 'plugin' || terms.length === 0) return node.sections;
  return node.sections
    .map((section) => ({ ...section, items: section.items.filter((item) => matches(item, terms)) }))
    .filter((section) => section.items.length > 0);
}

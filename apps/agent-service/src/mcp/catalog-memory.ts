import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Type, type Static } from 'typebox';
import {
  errorMessage,
  McpToolSummarySchema,
  parse,
  type McpServerConfig,
  type McpToolSummary,
} from '@atd/agent-contracts';
import type { Tool } from '@earendil-works/pi-mcp';
import { atomicWrite } from '../config.js';
import type { Logger } from '../logging.js';
import { matchToolPattern } from './servers.js';
import type { McpCatalogCounts } from './types.js';

/**
 * The last known tool, resource and prompt counts (`<dataDir>/mcp/catalog-counts.json`) and
 * redacted tool summaries (`<dataDir>/mcp/catalog-tools.json`) of each MCP server, so status rows
 * and passive tool previews stay informative while a server has no open connection: before its
 * first connect after a restart, after an idle close, or after a disconnect. Entries belong to the
 * configuration they were measured under (`reuseKey`), so an edited server starts empty until it
 * connects again. Nothing here is secret; unreadable files start empty and never fail status.
 */

const CountSchema = Type.Integer({ minimum: 0 });
const MAX_CACHED_TOOL_SUMMARIES = 500;

const ToolSummariesSchema = Type.Array(McpToolSummarySchema, {
  maxItems: MAX_CACHED_TOOL_SUMMARIES,
});

const CountsEntrySchema = Type.Object(
  {
    key: Type.String(),
    tools: CountSchema,
    resources: CountSchema,
    prompts: CountSchema,
    toolSummaries: Type.Optional(ToolSummariesSchema),
  },
  { additionalProperties: false },
);

const FileSchema = Type.Object(
  {
    version: Type.Literal(1),
    servers: Type.Record(Type.String(), CountsEntrySchema),
  },
  { additionalProperties: false },
);

const ToolsEntrySchema = Type.Object(
  { key: Type.String(), tools: ToolSummariesSchema },
  { additionalProperties: false },
);

const ToolsFileSchema = Type.Object(
  {
    version: Type.Literal(1),
    servers: Type.Record(Type.String(), ToolsEntrySchema),
  },
  { additionalProperties: false },
);

interface CountEntry {
  key: string;
  tools: number;
  resources: number;
  prompts: number;
}
type ToolEntry = Static<typeof ToolsEntrySchema>;

/** What connections use of the memory: recall counts/tools, note them, and wait for disk writes. */
export type CountMemory = Pick<CatalogMemory, 'recall' | 'remember' | 'flush'> &
  Partial<Pick<CatalogMemory, 'recallTools'>>;

export function catalogCountsFile(dataDir: string): string {
  return path.join(dataDir, 'mcp', 'catalog-counts.json');
}

export function catalogToolsFile(dataDir: string): string {
  return path.join(dataDir, 'mcp', 'catalog-tools.json');
}

export class CatalogMemory {
  private countsQueue: Promise<void> = Promise.resolve();
  private toolsQueue: Promise<void> = Promise.resolve();
  private countsUnsaved = false;
  private toolsUnsaved = false;

  private constructor(
    private readonly countsFile: string,
    private readonly toolsFile: string,
    private readonly entries: Map<string, CountEntry>,
    private readonly toolEntries: Map<string, ToolEntry>,
    private readonly log: Logger,
  ) {}

  /** Reads the files; missing, unreadable or malformed ones (logged) leave the memory empty. */
  static async load(dataDir: string, log: Logger): Promise<CatalogMemory> {
    const countsFile = catalogCountsFile(dataDir);
    const toolsFile = catalogToolsFile(dataDir);
    const entries = new Map<string, CountEntry>();
    const toolEntries = new Map<string, ToolEntry>();
    try {
      const saved = parse(FileSchema, JSON.parse(await readFile(countsFile, 'utf8')));
      for (const [serverId, entry] of Object.entries(saved.servers)) {
        entries.set(serverId, {
          key: entry.key,
          tools: entry.tools,
          resources: entry.resources,
          prompts: entry.prompts,
        });
        if (entry.toolSummaries) {
          toolEntries.set(serverId, { key: entry.key, tools: entry.toolSummaries });
        }
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        log.warn('MCP catalog counts could not be read; last-known counts start empty.', {
          error: errorMessage(error),
        });
      }
    }
    try {
      const savedTools = parse(ToolsFileSchema, JSON.parse(await readFile(toolsFile, 'utf8')));
      for (const [serverId, entry] of Object.entries(savedTools.servers)) {
        toolEntries.set(serverId, entry);
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        log.warn('MCP catalog tool summaries could not be read; cached summaries start empty.', {
          error: errorMessage(error),
        });
      }
    }
    return new CatalogMemory(countsFile, toolsFile, entries, toolEntries, log);
  }

  /** What `serverId` offered when it last connected under `key`; undefined for any other key. */
  recall(serverId: string, key: string): McpCatalogCounts | undefined {
    const entry = this.entries.get(serverId);
    if (entry?.key !== key) return undefined;
    return { tools: entry.tools, resources: entry.resources, prompts: entry.prompts };
  }

  /** Cached redacted tool summaries for `serverId` under `key`; undefined for any other key. */
  recallTools(serverId: string, key: string): McpToolSummary[] | undefined {
    const entry = this.toolEntries.get(serverId);
    if (entry?.key !== key) return undefined;
    return entry.tools.map((tool) => ({ ...tool }));
  }

  /** Notes what `serverId` offers under `key`; files are written only when something changed. */
  remember(
    serverId: string,
    key: string,
    counts: McpCatalogCounts,
    tools?: readonly McpToolSummary[],
  ): void {
    const entry = this.entries.get(serverId);
    const sameCounts =
      entry?.key === key &&
      entry.tools === counts.tools &&
      entry.resources === counts.resources &&
      entry.prompts === counts.prompts;
    if (!sameCounts) {
      this.entries.set(serverId, { key, ...counts });
      this.saveCounts();
    }
    if (tools !== undefined) {
      const normalized = tools.slice(0, MAX_CACHED_TOOL_SUMMARIES).map(normalizeSummary);
      const previous = this.toolEntries.get(serverId);
      if (previous?.key !== key || !sameSummaries(previous.tools, normalized)) {
        this.toolEntries.set(serverId, { key, tools: normalized });
        this.saveTools();
      }
    }
  }

  /** Drops a server that is gone. */
  forget(serverId: string): void {
    if (this.entries.delete(serverId)) this.saveCounts();
    if (this.toolEntries.delete(serverId)) this.saveTools();
  }

  /** Drops every server not in `serverIds`, such as one removed while the service was off. */
  retain(serverIds: Iterable<string>): void {
    const keep = new Set(serverIds);
    let droppedCounts = false;
    for (const serverId of this.entries.keys()) {
      if (keep.has(serverId)) continue;
      this.entries.delete(serverId);
      droppedCounts = true;
    }
    let droppedTools = false;
    for (const serverId of this.toolEntries.keys()) {
      if (keep.has(serverId)) continue;
      this.toolEntries.delete(serverId);
      droppedTools = true;
    }
    if (droppedCounts) this.saveCounts();
    if (droppedTools) this.saveTools();
  }

  /** Resolves once every change made so far is on disk (or its failure logged). */
  async flush(): Promise<void> {
    await Promise.all([this.countsQueue, this.toolsQueue]);
  }

  private saveCounts(): void {
    this.countsUnsaved = true;
    this.countsQueue = this.countsQueue.then(async () => {
      if (!this.countsUnsaved) return;
      this.countsUnsaved = false;
      try {
        await atomicWrite(this.countsFile, {
          version: 1,
          servers: Object.fromEntries(this.entries),
        });
      } catch (error) {
        this.log.warn('MCP catalog counts could not be saved.', { error: errorMessage(error) });
      }
    });
  }

  private saveTools(): void {
    this.toolsUnsaved = true;
    this.toolsQueue = this.toolsQueue.then(async () => {
      if (!this.toolsUnsaved) return;
      this.toolsUnsaved = false;
      try {
        await atomicWrite(this.toolsFile, {
          version: 1,
          servers: Object.fromEntries(this.toolEntries),
        });
      } catch (error) {
        this.log.warn('MCP catalog tool summaries could not be saved.', {
          error: errorMessage(error),
        });
      }
    });
  }
}

function normalizeSummary(summary: McpToolSummary): McpToolSummary {
  const title = summary.title?.trim().slice(0, 256);
  const description = summary.description?.trim().slice(0, 512);
  return {
    name: summary.name.slice(0, 256),
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
  };
}

/** Projects a live MCP tool definition into its redacted summary shape. */
export function toToolSummary(tool: Tool): McpToolSummary {
  return normalizeSummary({
    name: tool.name,
    ...(typeof tool.title === 'string' ? { title: tool.title } : {}),
    ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
  });
}

/** Filters tool summaries by the server record's `includeTools` / `excludeTools` globs. */
export function filterAllowedTools(
  record: McpServerConfig,
  tools: readonly McpToolSummary[],
): McpToolSummary[] {
  return tools.filter((tool) => {
    if (record.includeTools.length && !matchToolPattern(record.includeTools, [tool.name])) {
      return false;
    }
    if (record.excludeTools.length && matchToolPattern(record.excludeTools, [tool.name])) {
      return false;
    }
    return true;
  });
}

function sameSummaries(a: readonly McpToolSummary[], b: readonly McpToolSummary[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (item, index) =>
      item.name === b[index]?.name &&
      item.title === b[index]?.title &&
      item.description === b[index]?.description,
  );
}

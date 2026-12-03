import type { DocCalloutTone } from '../../content/docs-schema.ts';
import type { Localized } from '../../i18n/routes.ts';

/**
 * The docs pages' own words. Each doc's text is content (`content/docs/`) and each section's name
 * is in `content/docs-sections.ts`; these are the hub's heading and the labels around a doc.
 */
interface DocsCopy {
  /** The hub's heading, lit in dots; also the nav's link and the back bar's label. */
  title: string;
  lede: string;
  /** The hub's search result and share card title and text. */
  headTitle: string;
  headDescription: string;
  /** A doc's search result and share card title. */
  docTitle: (title: string) => string;
  /** The back bar's accessible name. */
  back: string;
  /** The name of the list of every doc, beside the text and in the narrow menu. */
  navLabel: string;
  /** The narrow menu's label, before the current doc's title. */
  menu: string;
  /** Heads a doc's contents, the links to its sections. */
  contents: string;
  updated: (date: string) => string;
  /** The links to the docs before and after this one, and their landmark's name. */
  previous: string;
  next: string;
  pager: string;
  /** A code block's copy button, its accessible name and its confirmation. */
  copy: string;
  copyCode: string;
  copied: string;
  /** What a shell example's bar calls it; other languages show their own names. */
  terminal: string;
  /** Each callout's label. */
  callouts: Record<DocCalloutTone, string>;
  /** Shown for a doc address that names no doc (the dev server serves any). */
  missing: string;
  search: DocsSearchCopy;
}

/** The search across every doc: its key, its dialog and what the dialog says while it works. */
interface DocsSearchCopy {
  /** The key that opens search, and the field's placeholder. */
  open: string;
  /** The dialog's name. */
  title: string;
  /** Heads the docs listed before anything is typed. */
  browse: string;
  loading: string;
  failed: string;
  empty: (query: string) => string;
  /** Announced as results change. */
  count: (count: number) => string;
  close: string;
  /** The key hints under the results. */
  move: string;
  select: string;
  dismiss: string;
}

export const docsCopy = {
  en: {
    title: 'Docs',
    lede: 'Guides and references for Atd: get started, use it every day, and build plugins that extend it.',
    headTitle: 'Docs — Atd',
    headDescription:
      'Guides and references for Atd, the open-source macOS AI agent: install it, connect a model, use commands, automations, skills and MCP servers, and build plugins.',
    docTitle: (title) => `${title} — Atd Docs`,
    back: 'Back to Docs',
    navLabel: 'Docs',
    menu: 'All docs',
    contents: 'On this page',
    updated: (date) => `Updated ${date}`,
    previous: 'Previous',
    next: 'Next',
    pager: 'More docs',
    copy: 'Copy',
    copyCode: 'Copy code',
    copied: 'Copied',
    terminal: 'Terminal',
    callouts: { note: 'Note', tip: 'Tip', warning: 'Warning' },
    missing: 'There is no doc at this address.',
    search: {
      open: 'Search docs',
      title: 'Search the docs',
      browse: 'All docs',
      loading: 'Loading search…',
      failed: 'Search couldn’t load. Check your connection, then open search again.',
      empty: (query) => `No results for “${query}”`,
      count: (count) => (count === 1 ? '1 result' : `${count} results`),
      close: 'Close',
      move: 'to move',
      select: 'to open',
      dismiss: 'to close',
    },
  },
  zh: {
    title: '文档',
    lede: 'Atd 的指南与参考：从入门、日常使用，到构建扩展 Atd 的插件。',
    headTitle: '文档 — Atd',
    headDescription:
      'Atd 开源 macOS AI 智能体的指南与参考：安装并连接模型，使用命令、自动化、技能与 MCP 服务器，以及构建插件。',
    docTitle: (title) => `${title} — Atd 文档`,
    back: '返回文档',
    navLabel: '文档',
    menu: '全部文档',
    contents: '目录',
    updated: (date) => `更新于 ${date}`,
    previous: '上一篇',
    next: '下一篇',
    pager: '更多文档',
    copy: '复制',
    copyCode: '复制代码',
    copied: '已复制',
    terminal: '终端',
    callouts: { note: '说明', tip: '提示', warning: '注意' },
    missing: '这个地址没有对应的文档。',
    search: {
      open: '搜索文档',
      title: '搜索文档',
      browse: '全部文档',
      loading: '正在加载搜索…',
      failed: '搜索加载失败。请检查网络连接，然后重新打开搜索。',
      empty: (query) => `没有与“${query}”相关的结果`,
      count: (count) => `${count} 条结果`,
      close: '关闭',
      move: '移动',
      select: '打开',
      dismiss: '关闭',
    },
  },
} satisfies Localized<DocsCopy>;

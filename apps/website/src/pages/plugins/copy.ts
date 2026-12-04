import type {
  PluginCategory,
  PluginComponentKind,
  PluginLayer,
} from '../../content/plugins-schema.ts';
import type { Localized } from '../../i18n/routes.ts';

export const PLUGIN_FILTER_CATEGORIES = [
  'all',
  'guardrails',
  'workflow',
  'interface',
  'themes',
] as const;
export type PluginFilterCategory = (typeof PLUGIN_FILTER_CATEGORIES)[number];

export const PLUGIN_FILTER_LAYERS = ['all', 1, 2, 3, 4] as const;
export type PluginFilterLayer = (typeof PLUGIN_FILTER_LAYERS)[number];

interface PluginsSearchCopy {
  open: string;
  title: string;
  browse: string;
  loading: string;
  failed: string;
  empty: (query: string) => string;
  count: (count: number) => string;
  close: string;
  move: string;
  select: string;
  dismiss: string;
}

interface PluginReviewCopy {
  heading: string;
  lede: string;
  contents: string;
  settings: string;
  capabilities: string;
  hooks: string;
  network: string;
  runtime: string;
  integrity: string;
  noneCapabilities: string;
  noneHooks: string;
  noneNetwork: string;
  anyHostWarning: string;
  runtimeSandboxed: string;
  runtimeResident: string;
  runtimeNone: string;
  volatile: string;
  hookModes: Record<'policy' | 'observe', string>;
}

interface PluginInstallCopy {
  cta: string;
  manualToggle: string;
  reviewNote: string;
  copyUrl: string;
  copiedUrl: string;
  pasteHint: string;
  downloadAtd: string;
}

interface PluginsCopy {
  title: string;
  lede: string;
  headTitle: string;
  headDescription: string;
  pluginTitle: (title: string) => string;
  back: string;
  allPlugins: string;
  filterCategoriesLabel: string;
  filterLayersLabel: string;
  allLayers: string;
  layerShort: (layer: PluginLayer) => string;
  layerLabel: Record<PluginLayer, string>;
  categories: Record<PluginFilterCategory, string>;
  categoryNames: Record<PluginCategory, string>;
  componentKinds: Record<PluginComponentKind, { label: string; one: string; many: string }>;
  emptyFilter: string;
  resetFilters: string;
  buildHeading: string;
  buildLede: string;
  buildLink: string;
  overview: string;
  highlights: string;
  requirements: (engine: string, updated: string) => string;
  updated: (date: string) => string;
  missing: string;
  search: PluginsSearchCopy;
  install: PluginInstallCopy;
  review: PluginReviewCopy;
}

export const pluginsCopy = {
  en: {
    title: 'Plugins',
    lede: 'Curated, open-source plugins for Atd. Inspect every permission before install, then add in one click.',
    headTitle: 'Plugins — Atd',
    headDescription:
      'Browse official Atd plugins for macOS: guardrails, host views, menu bar workflows, and accessible color themes with transparent permission reviews and one-click install.',
    pluginTitle: (title) => `${title} — Atd Plugins`,
    back: 'Back to Plugins',
    allPlugins: 'All plugins',
    filterCategoriesLabel: 'Filter by category',
    filterLayersLabel: 'Filter by layer',
    allLayers: 'All layers',
    layerShort: (layer) => `L${layer}`,
    layerLabel: {
      1: 'L1 Declarative',
      2: 'L2 Host UI',
      3: 'L3 Surfaces',
      4: 'L4 Runtime hooks',
    },
    categories: {
      all: 'All',
      guardrails: 'Guardrails',
      workflow: 'Workflow',
      interface: 'Interface',
      themes: 'Themes',
    },
    categoryNames: {
      guardrails: 'Guardrails',
      workflow: 'Workflow',
      interface: 'Interface',
      themes: 'Themes',
    },
    componentKinds: {
      instruction: { label: 'Instruction', one: 'instruction', many: 'instructions' },
      rule: { label: 'Rule', one: 'rule', many: 'rules' },
      command: { label: 'Command', one: 'command', many: 'commands' },
      view: { label: 'Host view', one: 'host view', many: 'host views' },
      surface: { label: 'Surface', one: 'surface', many: 'surfaces' },
      tool: { label: 'Tool', one: 'tool', many: 'tools' },
      hook: { label: 'Hook', one: 'hook', many: 'hooks' },
      trigger: { label: 'Trigger', one: 'trigger', many: 'triggers' },
      statusItem: { label: 'Menu bar item', one: 'menu bar item', many: 'menu bar items' },
      automation: { label: 'Automation', one: 'automation', many: 'automations' },
      theme: { label: 'Theme', one: 'theme', many: 'themes' },
      skill: { label: 'Skill', one: 'skill', many: 'skills' },
      agent: { label: 'Subagent', one: 'subagent', many: 'subagents' },
      mcp: { label: 'MCP server', one: 'MCP server', many: 'MCP servers' },
      preset: { label: 'Preset', one: 'preset', many: 'presets' },
    },
    emptyFilter: 'No plugins match the selected category and layer.',
    resetFilters: 'Show all plugins',
    buildHeading: 'Build your own plugin',
    buildLede:
      'Extend Atd with declarative rules, native host views, color themes, or sandboxed runtime hooks using the built-in atd CLI.',
    buildLink: 'Read the plugin guide',
    overview: 'Overview',
    highlights: 'What it adds',
    requirements: (engine, updated) => `Atd API ${engine} · macOS 15+ · Updated ${updated}`,
    updated: (date) => `Updated ${date}`,
    missing: 'There is no plugin at this address.',
    search: {
      open: 'Search plugins',
      title: 'Search plugins',
      browse: 'All plugins',
      loading: 'Loading search…',
      failed: 'Search couldn’t load. Check your connection, then open search again.',
      empty: (query) => `No plugins matching “${query}”`,
      count: (count) => (count === 1 ? '1 plugin' : `${count} plugins`),
      close: 'Close',
      move: 'to move',
      select: 'to open',
      dismiss: 'to close',
    },
    install: {
      cta: 'Install in Atd',
      manualToggle: 'Install URL',
      reviewNote:
        'Atd opens Settings › Extensions › Install plugin so you can review permissions first. Nothing runs during install, and plugins start turned off.',
      copyUrl: 'Copy plugin URL',
      copiedUrl: 'Copied — paste in Settings › Extensions › Install plugin',
      pasteHint: 'Or paste the URL directly in Settings › Extensions › Install plugin.',
      downloadAtd: 'Download Atd',
    },
    review: {
      heading: 'Review & permissions',
      lede: 'Generated directly from the package manifest and checked against its SHA-512 archive integrity before install.',
      contents: 'Contents',
      settings: 'Settings form',
      capabilities: 'Permissions & capabilities',
      hooks: 'Hooks',
      network: 'Network hosts',
      runtime: 'Runtime',
      integrity: 'Integrity',
      noneCapabilities: 'None — requests no host capabilities.',
      noneHooks: 'None — does not intercept agent runs.',
      noneNetwork: 'None — no network access.',
      anyHostWarning: 'Any internet host (*)',
      runtimeSandboxed: 'Sandboxed Node runtime',
      runtimeResident: 'Requests background resident mode (opt-in)',
      runtimeNone: 'None — declarative bundle only.',
      volatile: 'volatile',
      hookModes: { policy: 'policy', observe: 'observe' },
    },
  },
  zh: {
    title: '插件',
    lede: '精选开源 Atd 插件。安装前透明审阅每一项权限，在 macOS 上一键安装。',
    headTitle: '插件市场 — Atd',
    headDescription:
      '浏览 Atd 官方精选 macOS 插件：安全护栏、原生宿主视图、菜单栏工作流与高对比度主题，安装前完整展示权限审阅并支持一键安装。',
    pluginTitle: (title) => `${title} — Atd 插件`,
    back: '返回插件',
    allPlugins: '全部插件',
    filterCategoriesLabel: '按分类筛选',
    filterLayersLabel: '按层级筛选',
    allLayers: '全部层级',
    layerShort: (layer) => `L${layer}`,
    layerLabel: {
      1: 'L1 声明式',
      2: 'L2 宿主界面',
      3: 'L3 自定义界面',
      4: 'L4 运行时钩子',
    },
    categories: {
      all: '全部',
      guardrails: '安全护栏',
      workflow: '工作流',
      interface: '界面扩展',
      themes: '配色主题',
    },
    categoryNames: {
      guardrails: '安全护栏',
      workflow: '工作流',
      interface: '界面扩展',
      themes: '配色主题',
    },
    componentKinds: {
      instruction: { label: '指令', one: '条指令', many: '条指令' },
      rule: { label: '规则', one: '条规则', many: '条规则' },
      command: { label: '命令', one: '个命令', many: '个命令' },
      view: { label: '宿主视图', one: '个宿主视图', many: '个宿主视图' },
      surface: { label: '自定义界面', one: '个自定义界面', many: '个自定义界面' },
      tool: { label: '工具', one: '个工具', many: '个工具' },
      hook: { label: '钩子', one: '个钩子', many: '个钩子' },
      trigger: { label: '触发器', one: '个触发器', many: '个触发器' },
      statusItem: { label: '菜单栏项', one: '个菜单栏项', many: '个菜单栏项' },
      automation: { label: '自动化', one: '项自动化', many: '项自动化' },
      theme: { label: '主题', one: '套主题', many: '套主题' },
      skill: { label: '技能', one: '项技能', many: '项技能' },
      agent: { label: '子代理', one: '个子代理', many: '个子代理' },
      mcp: { label: 'MCP 服务器', one: '个 MCP 服务器', many: '个 MCP 服务器' },
      preset: { label: '预设', one: '个预设', many: '个预设' },
    },
    emptyFilter: '没有同时匹配当前分类与层级的插件。',
    resetFilters: '显示全部插件',
    buildHeading: '构建你自己的插件',
    buildLede:
      '使用 Atd 内置的 atd 命令行，编写声明式规则、原生宿主视图、颜色主题或沙盒运行时钩子。',
    buildLink: '阅读插件开发文档',
    overview: '简介',
    highlights: '主要特性',
    requirements: (engine, updated) => `Atd API ${engine} · macOS 15+ · 更新于 ${updated}`,
    updated: (date) => `更新于 ${date}`,
    missing: '这个地址没有对应的插件。',
    search: {
      open: '搜索插件',
      title: '搜索插件',
      browse: '全部插件',
      loading: '正在加载搜索…',
      failed: '搜索加载失败。请检查网络连接，然后重新打开搜索。',
      empty: (query) => `没有与“${query}”相关的插件`,
      count: (count) => `${count} 个插件`,
      close: '关闭',
      move: '移动',
      select: '打开',
      dismiss: '关闭',
    },
    install: {
      cta: '在 Atd 中安装',
      manualToggle: '手动安装链接',
      reviewNote:
        'Atd 会打开“设置 › 扩展 › 安装插件”供你先审阅权限。安装期间不会运行任何代码，插件默认处于关闭状态。',
      copyUrl: '复制插件链接',
      copiedUrl: '已复制 — 请粘贴到“设置 › 扩展 › 安装插件”',
      pasteHint: '也可以复制链接，粘贴到“设置 › 扩展 › 安装插件”。',
      downloadAtd: '下载 Atd',
    },
    review: {
      heading: '审阅与权限',
      lede: '直接由包清单生成，安装前会核验压缩包的 SHA-512 完整性。',
      contents: '包含内容',
      settings: '设置表单',
      capabilities: '权限与能力',
      hooks: '智能体钩子',
      network: '网络主机',
      runtime: '运行时',
      integrity: '完整性校验',
      noneCapabilities: '无 — 不请求任何宿主能力。',
      noneHooks: '无 — 不介入智能体运行流程。',
      noneNetwork: '无 — 不访问任何网络地址。',
      anyHostWarning: '任意互联网主机（*）',
      runtimeSandboxed: '沙盒 Node 运行时',
      runtimeResident: '请求后台常驻运行（需手动开启）',
      runtimeNone: '无 — 纯声明式插件包。',
      volatile: '每次运行重算',
      hookModes: { policy: '策略', observe: '观察' },
    },
  },
} satisfies Localized<PluginsCopy>;

/** Formats a component count chip concisely (`2 hooks` / `2 个钩子`). */
export function formatComponentCount(
  lang: 'en' | 'zh',
  kind: PluginComponentKind,
  count: number,
): string {
  const labels = pluginsCopy[lang].componentKinds[kind];
  return `${count} ${count === 1 ? labels.one : labels.many}`;
}

/** Formats bundle byte size cleanly (`2.4 KB` / `888 B`). */
export function formatBundleBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

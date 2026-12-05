import type { CapabilityTier } from '../../content/plugins-capabilities.ts';
import type { PluginLayer } from '../../content/plugins-schema.ts';
import type { Localized } from '../../i18n/routes.ts';

/**
 * The detail page's privacy section in plain words, and its collapsed technical details. Module and
 * tier names follow Atd's own install review (`docs/plugin-runtime.md`), so the page and the app
 * say the same thing.
 */
interface PluginPrivacyCopy {
  heading: string;
  lede: string;
  codeTitle: string;
  code: { none: string; sandboxed: string; resident: string };
  internetTitle: string;
  internet: {
    offline: string;
    hosts: (hosts: string) => string;
    anyHost: string;
    web: string;
  };
  permissionsTitle: string;
  noPermissions: string;
  /** Capability modules by the name Atd's review gives them. */
  modules: Record<string, string>;
  onlyHosts: (hosts: string) => string;
  tiers: Record<CapabilityTier, { name: string; text: string }>;
  hooksTitle: string;
  /** What a hook on each event does, in the user's terms. */
  hookEvents: Record<string, string>;
  hookModes: Record<'policy' | 'observe', string>;
  assurancesTitle: string;
  assurances: readonly string[];
  technical: {
    summary: string;
    id: string;
    version: string;
    layer: string;
    layers: Record<PluginLayer, string>;
    engine: string;
    parts: string;
    capabilities: string;
    hooks: string;
    runtime: string;
    resident: string;
    package: string;
    integrity: string;
    source: string;
    catalog: string;
    none: string;
  };
}

export const privacyCopy: Localized<PluginPrivacyCopy> = {
  en: {
    heading: 'Privacy & permissions',
    lede: 'What it runs, where it connects and what it asks you for, straight from the plugin’s own package.',
    codeTitle: 'What it runs',
    code: {
      none: 'No code at all. It is made of rules, text and settings that Atd reads and applies itself.',
      sandboxed:
        'Its code runs in Atd’s sandbox, started only when needed. It can reach nothing beyond the permissions below.',
      resident: 'It may also ask to keep running in the background. That is your choice.',
    },
    internetTitle: 'The internet',
    internet: {
      offline: 'Never connects to the internet.',
      hosts: (hosts) => `Connects only to ${hosts}. Atd refuses any other address.`,
      anyHost: 'Can connect to any website.',
      web: 'Searches and reads the web through Atd.',
    },
    permissionsTitle: 'What it asks you for',
    noPermissions: 'Nothing. It needs no permissions.',
    modules: {
      ai: 'Use AI',
      agent: 'Run agent tasks',
      memory: 'Use your memory',
      mcp: 'Use MCP tools',
      web: 'Search and read the web',
      net: 'Fetch from the web',
      notifications: 'Show notifications',
      status: 'Update its menu bar item',
      resources: 'Store its own data',
      files: 'Choose files',
      clipboard: 'Use your clipboard',
      selection: 'Read selected text',
      links: 'Open links',
      ui: 'Open its views and windows',
    },
    onlyHosts: (hosts) => `Only ${hosts}`,
    tiers: {
      open: { name: 'No permission needed', text: 'There is nothing to allow.' },
      gesture: { name: 'Only when you act', text: 'You act in the panel each time.' },
      grant: { name: 'Allowed once', text: 'You allow it once and can revoke it.' },
      sensitive: { name: 'Sensitive access', text: 'You allow it explicitly and can revoke it.' },
    },
    hooksTitle: 'How it joins the agent’s work',
    hookEvents: {
      'prompt.compose': 'Adds its own section to what the agent is told in each task.',
      'input.transform': 'Can rewrite or answer your message before the agent reads it.',
      'context.inject': 'Adds information before the agent answers each message.',
      'context.rewrite': 'Can trim or change what the agent sees of the conversation.',
      'tool.before': 'Checks each tool call before it runs, and can ask you or stop it.',
      'tool.after': 'Reads what each tool returns and can hide or change parts of it.',
      'compact.before': 'Adds its wishes when you compact a conversation.',
      'turn.end': 'Notices when the agent finishes each reply.',
      'run.end': 'Notices when a task finishes, with how it ended and how long it took.',
      'model.select': 'Notices which model a task uses.',
    },
    hookModes: {
      policy: 'Can change what happens',
      observe: 'Only watches, never changes or delays anything',
    },
    assurancesTitle: 'Always',
    assurances: [
      'Nothing runs while it installs, and it starts turned off.',
      'Each permission is asked once, and you can revoke it on the plugin’s page in Settings › Extensions.',
      'An update that asks for more runs only what you approved until you accept the change.',
      'You can turn off any single part, or the whole plugin, at any time.',
    ],
    technical: {
      summary: 'Technical details',
      id: 'Plugin ID',
      version: 'Version',
      layer: 'Highest layer',
      layers: {
        1: 'Declarative content',
        2: 'Interface Atd draws',
        3: 'Surfaces',
        4: 'Runtime code',
      },
      engine: 'Plugin API',
      parts: 'Parts',
      capabilities: 'Capabilities',
      hooks: 'Hooks',
      runtime: 'Runtime entry',
      resident: 'asks to stay resident',
      package: 'Package',
      integrity: 'SHA-512 integrity',
      source: 'Source',
      catalog: 'Catalog',
      none: 'None',
    },
  },
  zh: {
    heading: '隐私与权限',
    lede: '它运行什么、连接到哪里、会向你申请什么，全部直接来自插件自己的包。',
    codeTitle: '它运行什么',
    code: {
      none: '完全不含代码。它只由 Atd 自己读取并执行的规则、文字和设置组成。',
      sandboxed: '它的代码在 Atd 的沙盒中运行，只在需要时启动，除下面的权限外什么都碰不到。',
      resident: '它还可能请求在后台常驻运行，是否允许由你决定。',
    },
    internetTitle: '联网',
    internet: {
      offline: '从不连接互联网。',
      hosts: (hosts) => `只连接 ${hosts}，Atd 会拒绝其他任何地址。`,
      anyHost: '可以连接任意网站。',
      web: '通过 Atd 搜索和阅读网页。',
    },
    permissionsTitle: '它会向你申请什么',
    noPermissions: '什么都不申请，它不需要任何权限。',
    modules: {
      ai: '使用 AI',
      agent: '运行智能体任务',
      memory: '使用你的记忆',
      mcp: '使用 MCP 工具',
      web: '搜索和阅读网页',
      net: '从网络获取内容',
      notifications: '显示通知',
      status: '更新其菜单栏项目',
      resources: '存储自己的数据',
      files: '选择文件',
      clipboard: '使用剪贴板',
      selection: '读取所选文本',
      links: '打开链接',
      ui: '打开其视图和窗口',
    },
    onlyHosts: (hosts) => `仅限 ${hosts}`,
    tiers: {
      open: { name: '无需权限', text: '没有需要你允许的。' },
      gesture: { name: '仅在你操作时', text: '每次都由你在面板中亲自操作。' },
      grant: { name: '仅询问一次', text: '允许一次即可，之后可以撤销。' },
      sensitive: { name: '敏感访问', text: '需要你明确允许，之后可以撤销。' },
    },
    hooksTitle: '它如何参与智能体的工作',
    hookEvents: {
      'prompt.compose': '在每个任务给智能体的说明中加入自己的一段。',
      'input.transform': '可在智能体读取之前改写或直接回复你的消息。',
      'context.inject': '在智能体回答每条消息前补充信息。',
      'context.rewrite': '可以精简或修改智能体看到的对话内容。',
      'tool.before': '在每次工具调用执行前检查，可以先问你或直接拦下。',
      'tool.after': '读取每个工具返回的内容，可以隐藏或修改其中一部分。',
      'compact.before': '在你压缩对话时加入自己的要求。',
      'turn.end': '在智能体每次回复结束时得知。',
      'run.end': '在任务结束时得知结果和用时。',
      'model.select': '得知任务使用的是哪个模型。',
    },
    hookModes: {
      policy: '可以改变接下来发生的事',
      observe: '只是旁观，绝不改变或拖慢任何事',
    },
    assurancesTitle: '始终如此',
    assurances: [
      '安装期间不会运行任何东西，插件默认处于关闭状态。',
      '每项权限只询问一次，你可以在“设置 › 扩展”的插件页面中撤销。',
      '如果更新申请了更多权限，在你接受之前它只运行你批准过的部分。',
      '你随时可以关闭其中任何一部分，或关闭整个插件。',
    ],
    technical: {
      summary: '技术细节',
      id: '插件 ID',
      version: '版本',
      layer: '最高层级',
      layers: {
        1: '声明式内容',
        2: 'Atd 绘制的界面',
        3: '自定义界面',
        4: '运行时代码',
      },
      engine: '插件 API',
      parts: '组成部分',
      capabilities: '能力',
      hooks: '钩子',
      runtime: '运行时入口',
      resident: '请求常驻运行',
      package: '插件包',
      integrity: 'SHA-512 完整性',
      source: '源代码',
      catalog: '目录',
      none: '无',
    },
  },
};

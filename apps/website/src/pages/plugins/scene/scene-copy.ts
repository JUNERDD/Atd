import type { ThemeMode } from '../../../content/plugins-schema.ts';
import type { Localized } from '../../../i18n/routes.ts';

/**
 * The fixed words of the demo scenes and theme previews. Atd's own chrome uses the app's strings
 * (apps/desktop/src/i18n/locales: `panel`, `tasks`, `plugins`), so the scene reads as the app
 * does in each language; the rest are the labels screen readers hear for each step. What a scene
 * shows comes from the plugin's `demo`; nothing here describes a particular plugin.
 */
interface SceneCopy {
  /** Prefixes the caption as the figure's label: "Demo: …". */
  demo: string;
  /** The panel's title before a task has one, and over the home screen. */
  newTask: string;
  /** The home screen's welcome, where no plugin view takes its place. */
  welcome: string;
  welcomeHint: string;
  composer: string;
  followUp: string;
  /** The composer's permission tier and model, as the configuration row shows them. */
  policy: string;
  model: string;
  /** The settled turn header under a request: its time and model. */
  worked: string;
  /** The verb a tool row leads with, by tool; other tools read by their own name. */
  steps: Record<string, string>;
  shell: string;
  lines: (count: number) => string;
  /**
   * What a plugin did to a call and why, after its name, worded as the app's tasks.json words it
   * (`pluginEffect`, `permission.forced`): "<Plugin> changed the result: <reason>".
   */
  changedResult: (reason: string) => string;
  blockedCall: (reason: string) => string;
  /** The plugin's reason in an approval, after its name: "<Plugin> asks you to confirm: …". */
  asksConfirm: (reason: string) => string;
  search: string;
  back: string;
  /** Under a launch pill's description: the plugin it comes from. */
  from: (name: string) => string;
  /** Spoken labels. */
  you: string;
  atd: string;
  approval: string;
  blocked: string;
  command: string;
  commandsLabel: string;
  mac: string;
  phone: string;
  macNotification: string;
  phoneNotification: string;
  menuBar: string;
  /** Said before a list that opens in Atd's panel over the desktop. */
  inPanel: string;
  /** The Mac's menu bar clock and the phone's Lock Screen, on the day the desktop shows. */
  now: string;
  clock: string;
  phoneDate: string;
  themePanel: {
    title: string;
    user: string;
    agent: string;
    file: string;
    /** The line the edit adds to that file. */
    line: string;
    error: string;
    draft: string;
  };
  modes: Record<ThemeMode, string>;
}

export const sceneCopy = {
  en: {
    demo: 'Demo',
    newTask: 'New task',
    welcome: 'What can I help with?',
    welcomeHint: 'Ask anything, or start with a command.',
    composer: 'Ask anything…',
    followUp: 'Ask a follow-up…',
    policy: 'Auto approval',
    model: 'GPT-6 Astra',
    worked: 'Worked for 14s · GPT-6 Astra',
    steps: { read: 'Read file', write: 'Write file', edit: 'Edit file', bash: 'Run command' },
    shell: 'Shell',
    lines: (count) => `${count} ${count === 1 ? 'line' : 'lines'}`,
    changedResult: (reason) => `changed the result: ${reason}`,
    blockedCall: (reason) => `blocked this call: ${reason}`,
    asksConfirm: (reason) => `asks you to confirm: ${reason}`,
    search: 'Search',
    back: 'Back',
    from: (name) => `From ${name}`,
    you: 'You',
    atd: 'Atd',
    approval: 'Atd asks first',
    blocked: 'Stopped by the plugin',
    command: 'Command',
    commandsLabel: 'Commands',
    mac: 'Your Mac',
    phone: 'Your phone',
    macNotification: 'Notification on your Mac',
    phoneNotification: 'Notification on your phone',
    menuBar: 'In the menu bar',
    inPanel: 'Opens in Atd’s panel',
    now: 'now',
    clock: 'Tue Oct 6 9:41 AM',
    phoneDate: 'Tuesday, October 6',
    themePanel: {
      title: 'Tidy the README',
      user: 'Fix the broken links in the README.',
      agent: 'Fixed two of the three links.',
      file: 'README.md',
      line: 'See [the setup guide](docs/setup.md).',
      error: 'One link still fails',
      draft: 'Check the last link too',
    },
    modes: { light: 'Light', dark: 'Dark' },
  },
  zh: {
    demo: '演示',
    newTask: '新任务',
    welcome: '有什么可以帮你？',
    welcomeHint: '直接提问，或用命令开始。',
    composer: '输入任何内容…',
    followUp: '继续追问…',
    policy: '自动批准',
    model: 'GPT-6 Astra',
    worked: '用时 14s · GPT-6 Astra',
    steps: { read: '读取文件', write: '写入文件', edit: '编辑文件', bash: '运行命令' },
    shell: 'Shell',
    lines: (count) => `${count} 行`,
    changedResult: (reason) => `改写了结果：${reason}`,
    blockedCall: (reason) => `拦截了此调用：${reason}`,
    asksConfirm: (reason) => `要求你确认：${reason}`,
    search: '搜索',
    back: '返回',
    from: (name) => `来自 ${name}`,
    you: '你',
    atd: 'Atd',
    approval: 'Atd 先问你',
    blocked: '已被插件拦下',
    command: '命令',
    commandsLabel: '命令',
    mac: '你的 Mac',
    phone: '你的手机',
    macNotification: 'Mac 上的通知',
    phoneNotification: '手机上的通知',
    menuBar: '在菜单栏中',
    inPanel: '在 Atd 面板中打开',
    now: '现在',
    clock: '10月6日 周二 上午9:41',
    phoneDate: '10月6日 星期二',
    themePanel: {
      title: '整理 README',
      user: '修好 README 里失效的链接。',
      agent: '三个链接修好了两个。',
      file: 'README.md',
      line: '参见[安装指南](docs/setup.md)。',
      error: '还有一个链接打不开',
      draft: '最后那个链接也看看',
    },
    modes: { light: '浅色', dark: '深色' },
  },
} satisfies Localized<SceneCopy>;

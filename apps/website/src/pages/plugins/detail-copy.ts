import type { PluginPlaceId, PluginWhen } from '../../content/plugins-schema.ts';
import type { Localized } from '../../i18n/routes.ts';

/**
 * The detail page's copy: the hero's facts, what you can do, where it shows up, its settings, more
 * plugins and the end. Privacy and the technical details have their own module (`privacy-copy.ts`).
 */
interface PluginDetailCopy {
  license: string;
  requires: (release: string) => string;
  /** The hero's facts at a glance: a label over each value. */
  glance: {
    label: string;
    code: string;
    sandboxed: string;
    none: string;
    permissions: string;
    network: string;
    anyHost: string;
    manySites: (count: number) => string;
    web: string;
    offline: string;
    requires: string;
    atd: (release: string) => string;
    updated: string;
  };
  demoLabel: string;
  themesLabel: string;
  usesHeading: string;
  placesHeading: string;
  placesLede: string;
  /** What each place is, in a line, under its name. */
  placeDescriptions: Record<PluginPlaceId, string>;
  /** A command's placements, where its place holds more than one. */
  slots: Record<string, string>;
  commandsNote: string;
  rules: Record<'block' | 'ask' | 'allow', string>;
  when: {
    interval: (minutes: number) => string;
    daily: (time: string) => string;
    weekly: (days: readonly number[], time: string) => string;
    shortcut: string;
    files: string;
    other: string;
  };
  settingsHeading: string;
  settingsLede: string;
  settings: {
    on: string;
    off: string;
    empty: string;
    secret: string;
    required: string;
    range: (min: number | undefined, max: number | undefined) => string | null;
    defaultValue: string;
    /** A choice with nothing chosen yet, as Atd's menu shows it. */
    choose: string;
    /** A menu's choices under it: each by name when they are few, else how many there are. */
    choiceList: (choices: readonly string[]) => string;
    choiceCount: (count: number) => string;
  };
  moreHeading: string;
  endTitle: string;
}

export const detailCopy: Localized<PluginDetailCopy> = {
  en: {
    license: 'License',
    requires: (release) => `Requires Atd ${release} or later`,
    glance: {
      label: 'At a glance',
      code: 'Code',
      sandboxed: 'Sandboxed',
      none: 'None',
      permissions: 'Permissions',
      network: 'Network',
      anyHost: 'Any website',
      manySites: (count) => `${count} websites`,
      web: 'Web search',
      offline: 'Offline',
      requires: 'Requires',
      atd: (release) => `Atd ${release} or later`,
      updated: 'Updated',
    },
    demoLabel: 'See it in Atd',
    themesLabel: 'Its themes in light and dark',
    usesHeading: 'What you can do',
    placesHeading: 'Where it shows up in Atd',
    placesLede: 'Everything it adds, and where you will find it once it is on.',
    placeDescriptions: {
      menuBar: 'An item in your Mac’s menu bar, next to the clock.',
      taskPanel: 'Inside the task panel, where you work with the agent.',
      slashMenu: 'In the / menu of the task panel’s message field.',
      homeScreen: 'On the panel’s home screen, before you start a task.',
      selectionToolbar: 'In the toolbar that appears when you select text in any app.',
      screenshots: 'On text you capture from the screen.',
      window: 'In a window of its own.',
      notifications: 'As notifications on your Mac.',
      agent: 'In how the agent works: what it is told and what it may run.',
      background: 'In the background, on its own, without a conversation.',
      appearance: 'In Settings › General › Color theme.',
      commands: 'In Settings › Commands, where you can run it or give it a shortcut.',
    },
    slots: {
      slash: 'In the / menu',
      selectionToolbar: 'On the selection toolbar',
      screenshotText: 'On captured text',
      turnActions: 'Under each answer',
      turnSelection: 'When you select text in an answer',
      userMessage: 'On your messages',
      panelHeader: 'In the panel header',
      'itemMenu:session': 'In a task’s menu',
      composerAttach: 'In the attach menu',
      mention: 'When you type @',
      statusItems: 'In its menu bar menu',
    },
    commandsNote:
      'Its commands are also in Settings › Commands, where you can run them or give them a shortcut.',
    rules: {
      block: 'Never runs',
      ask: 'Asks you first',
      allow: 'Always allowed',
    },
    when: {
      interval: (minutes) =>
        minutes % 60 === 0
          ? minutes === 60
            ? 'Every hour'
            : `Every ${minutes / 60} hours`
          : `Every ${minutes} minutes`,
      daily: (time) => `Every day at ${time}`,
      weekly: (days, time) =>
        `Every ${days.map((day) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][day]).join(', ')} at ${time}`,
      shortcut: 'When you press',
      files: 'When you send it files',
      other: 'On its own',
    },
    settingsHeading: 'Make it yours',
    settingsLede: 'Change these on the plugin’s Settings tab in Atd. They start as shown here.',
    settings: {
      on: 'On',
      off: 'Off',
      empty: 'Empty',
      secret: 'Saved in your Mac’s keychain',
      required: 'Required',
      range: (min, max) =>
        min !== undefined && max !== undefined
          ? `${min} to ${max}`
          : min !== undefined
            ? `At least ${min}`
            : max !== undefined
              ? `At most ${max}`
              : null,
      defaultValue: 'Starts as',
      choose: 'Choose…',
      choiceList: (choices) => `Choices: ${choices.join(', ')}`,
      choiceCount: (count) => `${count} choices`,
    },
    moreHeading: 'More plugins',
    endTitle: 'Find more for Atd',
  },
  zh: {
    license: '许可证',
    requires: (release) => `需要 Atd ${release} 或更高版本`,
    glance: {
      label: '一览',
      code: '代码',
      sandboxed: '沙盒中运行',
      none: '无',
      permissions: '权限',
      network: '网络',
      anyHost: '任意网站',
      manySites: (count) => `${count} 个网站`,
      web: '网页搜索',
      offline: '不联网',
      requires: '需要',
      atd: (release) => `Atd ${release} 或更高`,
      updated: '更新',
    },
    demoLabel: '在 Atd 中的样子',
    themesLabel: '各主题的浅色与深色效果',
    usesHeading: '你可以用它做什么',
    placesHeading: '它出现在 Atd 的哪里',
    placesLede: '它添加的全部内容，以及打开后你会在哪里看到它们。',
    placeDescriptions: {
      menuBar: 'Mac 菜单栏里、时钟旁边的一项。',
      taskPanel: '在你与智能体一起工作的任务面板里。',
      slashMenu: '在任务面板输入框的 / 菜单里。',
      homeScreen: '在开始任务之前的面板主屏幕上。',
      selectionToolbar: '在任意 App 中选中文字时出现的选择文字工具栏里。',
      screenshots: '在你从屏幕截取的文字上。',
      window: '在它自己的窗口里。',
      notifications: '以 Mac 通知的形式出现。',
      agent: '在智能体的工作方式里：它收到什么说明、可以运行什么。',
      background: '在后台自行运行，不需要对话。',
      appearance: '在“设置 › 通用 › 颜色主题”里。',
      commands: '在“设置 › 命令”里，你可以运行它或为它设置快捷键。',
    },
    slots: {
      slash: '在 / 菜单中',
      selectionToolbar: '在选择文字工具栏上',
      screenshotText: '在截取的文字上',
      turnActions: '在每条回答下方',
      turnSelection: '在回答中选中文字时',
      userMessage: '在你的消息上',
      panelHeader: '在任务面板标题栏',
      'itemMenu:session': '在任务的菜单中',
      composerAttach: '在附件菜单中',
      mention: '在你输入 @ 时',
      statusItems: '在它的菜单栏菜单中',
    },
    commandsNote: '它的命令也会出现在“设置 › 命令”中，你可以在那里运行它们或设置快捷键。',
    rules: {
      block: '绝不运行',
      ask: '先问你',
      allow: '始终允许',
    },
    when: {
      interval: (minutes) =>
        minutes % 60 === 0
          ? minutes === 60
            ? '每小时'
            : `每 ${minutes / 60} 小时`
          : `每 ${minutes} 分钟`,
      daily: (time) => `每天 ${time}`,
      weekly: (days, time) =>
        `每周${days.map((day) => ['日', '一', '二', '三', '四', '五', '六'][day]).join('、')} ${time}`,
      shortcut: '按下快捷键时',
      files: '当你把文件交给它时',
      other: '自行运行',
    },
    settingsHeading: '按你的习惯调整',
    settingsLede: '在 Atd 中插件的“设置”页里修改。下面是它们的初始状态。',
    settings: {
      on: '开',
      off: '关',
      empty: '留空',
      secret: '保存在 Mac 的钥匙串中',
      required: '必填',
      range: (min, max) =>
        min !== undefined && max !== undefined
          ? `${min} 到 ${max}`
          : min !== undefined
            ? `至少 ${min}`
            : max !== undefined
              ? `最多 ${max}`
              : null,
      defaultValue: '初始为',
      choose: '请选择…',
      choiceList: (choices) => `可选：${choices.join('、')}`,
      choiceCount: (count) => `共 ${count} 个选项`,
    },
    moreHeading: '更多插件',
    endTitle: '为 Atd 找到更多',
  },
};

/** When a trigger or an automation runs, in words; a shortcut's keys follow `when.shortcut`. */
export function whenText(when: PluginWhen, copy: PluginDetailCopy): string {
  switch (when.kind) {
    case 'interval':
      return copy.when.interval(when.minutes);
    case 'daily':
      return copy.when.daily(when.time);
    case 'weekly':
      return copy.when.weekly(when.days, when.time);
    case 'shortcut':
      return copy.when.shortcut;
    case 'files':
      return copy.when.files;
    case 'other':
      return copy.when.other;
  }
}

import type { Localized } from '../i18n/routes.ts';

/**
 * The docs' sections, in the order the hub and the sidebar list them. A doc names its section by
 * id in its frontmatter (`section: plugins`); the build fails on an id this list does not hold.
 */
export const DOC_SECTIONS = [
  {
    id: 'start',
    title: { en: 'Get started', zh: '入门' },
    summary: {
      en: 'Install Atd, give it the permissions it needs, connect a model and hand it your first task.',
      zh: '安装 Atd，授予它所需的权限，连接模型，再交给它第一个任务。',
    },
  },
  {
    id: 'use',
    title: { en: 'Using Atd', zh: '使用 Atd' },
    summary: {
      en: 'Work with Atd every day: commands, selected text and screenshots, automations, apps, skills, MCP servers, memory and computer use.',
      zh: '日常使用 Atd：命令、选中文字与截图、自动化、应用、技能、MCP 服务器、记忆与电脑操作。',
    },
  },
  {
    id: 'plugins',
    title: { en: 'Plugin development', zh: '插件开发' },
    summary: {
      en: 'Add commands, panels, hooks and rules to Atd with a plugin you build in your own project.',
      zh: '在自己的项目里构建插件，为 Atd 添加命令、面板、钩子与规则。',
    },
  },
] as const satisfies readonly {
  id: string;
  title: Localized<string>;
  summary: Localized<string>;
}[];

export type DocSectionId = (typeof DOC_SECTIONS)[number]['id'];

export function isDocSectionId(value: string): value is DocSectionId {
  return DOC_SECTIONS.some((section) => section.id === value);
}

/** The section a doc names; every `DocSectionId` is one of `DOC_SECTIONS`. */
export function docSection(id: DocSectionId): (typeof DOC_SECTIONS)[number] {
  const section = DOC_SECTIONS.find((candidate) => candidate.id === id);
  if (!section) throw new Error(`DOC_SECTIONS has no section "${id}".`);
  return section;
}

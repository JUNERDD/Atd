import type { ReactNode } from 'react';
import {
  Ban,
  Check,
  Copy,
  FilePen,
  FilePenLine,
  FilePlus,
  FileText,
  Terminal,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { PluginDemoStep } from '../../../content/plugins-market-schema';
import { useCopy } from '../../../i18n/lang';
import { sceneCopy } from './scene-copy';
import './transcript.css';

/**
 * A conversation's steps as the transcript draws them (apps/desktop: `transcript/`): the user's
 * bubble with its turn header, the agent's text, tool rows opened onto their result card with the
 * plugin's effect line under the row, and the approval Atd asks for. `plugin` is the plugin's name,
 * which those lines lead with as the app's do: "<Plugin> changed the result: <reason>".
 */

type Step<K extends string> = Extract<PluginDemoStep, Record<K, unknown>>;
type Tool = Step<'tool'>['tool'];

const TOOL_ICONS: Record<string, LucideIcon> = {
  read: FileText,
  edit: FilePen,
  write: FilePlus,
  bash: Terminal,
};

/** The verb a tool's row leads with: Atd's for its own tools, the tool's name for any other. */
function toolTitle(titles: Readonly<Record<string, string>>, name: string) {
  return titles[name] ?? name;
}

/**
 * One plugin effect under a tool row (apps/desktop: `plugin-effect-line.tsx`): the plugin's name,
 * then the sentence saying what it did and why, which wraps beside the name.
 */
function EffectLine({
  icon: Icon,
  plugin,
  text,
}: {
  icon: LucideIcon;
  plugin: string;
  text: string;
}) {
  return (
    <p className="atd-effect">
      <span className="atd-effect__icon">
        <Icon aria-hidden="true" />
      </span>
      <span className="atd-effect__plugin">{plugin}</span>{' '}
      <span className="atd-effect__text">{text}</span>
    </p>
  );
}

/** A tool's result card: a header with its label and meta over the body. */
function ToolCard({
  icon: Icon,
  label,
  meta,
  children,
}: {
  icon: LucideIcon;
  label: string;
  meta?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="atd-card">
      <div className="atd-card__header">
        <Icon className="atd-card__icon" aria-hidden="true" />
        <span className="atd-card__label">{label}</span>
        {meta ? (
          <>
            {' '}
            <span className="atd-card__meta">{meta}</span>
          </>
        ) : null}
        <span className="atd-card__copy" aria-hidden="true">
          <Copy />
        </span>
      </div>
      <div className="atd-card__body">{children}</div>
    </div>
  );
}

/** The card a tool's output opens onto: a file with line numbers, a diff, or a shell session. */
function ToolResult({ tool }: { tool: Tool & { output: string[] } }) {
  const t = useCopy(sceneCopy);
  const { name, input, output } = tool;
  if (name === 'bash') {
    return (
      <ToolCard icon={Terminal} label={t.shell}>
        <code className="atd-shell__command">
          <span className="atd-shell__prompt">$ </span>
          {input}
        </code>
        <span className="atd-shell__output">
          {output.map((line, index) => (
            <code key={index}>{line}</code>
          ))}
        </span>
      </ToolCard>
    );
  }
  const file = input.split('/').at(-1) ?? input;
  if (name === 'edit') {
    return (
      <ToolCard
        icon={FilePen}
        label={file}
        meta={<span className="atd-diff__count">+{output.length}</span>}
      >
        <span className="atd-code" data-diff="">
          {output.map((line, index) => (
            <code key={index} className="atd-code__line" data-added="">
              <span className="atd-code__number" aria-hidden="true">
                +
              </span>
              {line}
            </code>
          ))}
        </span>
      </ToolCard>
    );
  }
  return (
    <ToolCard icon={TOOL_ICONS[name] ?? FileText} label={file} meta={t.lines(output.length)}>
      <span className="atd-code">
        {output.map((line, index) => (
          <code key={index} className="atd-code__line">
            <span className="atd-code__number" aria-hidden="true">
              {index + 1}
            </span>
            {line}
          </code>
        ))}
      </span>
    </ToolCard>
  );
}

/** A tool row opened onto its result, with the plugin's change to that result under the row. */
function ToolStep({ tool, plugin }: { tool: Tool; plugin: string }) {
  const t = useCopy(sceneCopy);
  const Icon = TOOL_ICONS[tool.name] ?? Wrench;
  return (
    <div className="atd-tool">
      <p className="atd-tool__row">
        <Icon className="atd-tool__icon" aria-hidden="true" />
        <span className="atd-tool__title">{toolTitle(t.steps, tool.name)}</span>{' '}
        <span className="atd-tool__target" data-mono={tool.name === 'bash' ? '' : undefined}>
          {tool.input}
        </span>
      </p>
      {tool.note ? (
        <EffectLine icon={FilePenLine} plugin={plugin} text={t.changedResult(tool.note)} />
      ) : null}
      {tool.output ? (
        <div className="atd-tool__body">
          <ToolResult tool={{ ...tool, output: tool.output }} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * The approval Atd asks for before a call runs: the composer's popover, here where the call waits
 * in the conversation. Its glass is the step's own box (see transcript.css). The plugin's reason
 * sits over the decisions, Allow once first and focused, as the popover opens.
 */
function Approval({ ask, plugin }: { ask: Step<'ask'>['ask']; plugin: string }) {
  const t = useCopy(sceneCopy);
  return (
    <>
      <span className="sr-only">{t.approval}: </span>
      <div className="atd-approval__header">
        <span className="atd-approval__close" aria-hidden="true">
          <X />
        </span>
        <span className="atd-approval__title">{ask.title}</span>
      </div>
      <p className="atd-approval__note">
        <span className="atd-approval__plugin">{plugin}</span> {t.asksConfirm(ask.reason)}
      </p>
      <p className="atd-approval__decisions">
        <span className="atd-button" data-focused="">
          {ask.allow}
          <kbd className="atd-kbd" aria-hidden="true">
            ↩
          </kbd>
        </span>{' '}
        <span className="atd-button">
          {ask.deny}
          <kbd className="atd-kbd" aria-hidden="true">
            ⎋
          </kbd>
        </span>
      </p>
    </>
  );
}

/** One step as the transcript shows it. */
export function TranscriptStep({ step, plugin }: { step: PluginDemoStep; plugin: string }) {
  const t = useCopy(sceneCopy);
  if ('user' in step || 'command' in step) {
    return (
      <>
        <p className="atd-user">
          <span className="sr-only">{t.you}: </span>
          {'user' in step ? (
            step.user
          ) : (
            <span className="atd-user__command">{step.command.title.replace(/^\/*/, '/')}</span>
          )}
        </p>
        <p className="atd-turn-header" aria-hidden="true">
          <Check />
          {t.worked}
        </p>
      </>
    );
  }
  if ('agent' in step) {
    return (
      <p className="atd-agent">
        <span className="sr-only">{t.atd}: </span>
        {step.agent}
      </p>
    );
  }
  if ('tool' in step) return <ToolStep tool={step.tool} plugin={plugin} />;
  if ('ask' in step) return <Approval ask={step.ask} plugin={plugin} />;
  if ('blocked' in step) {
    return (
      <div className="atd-tool">
        <p className="atd-tool__row">
          <Ban className="atd-tool__icon" aria-hidden="true" />
          <span className="sr-only">{t.blocked}: </span>
          <span className="atd-tool__title">{step.blocked.title}</span>
        </p>
        <EffectLine icon={Ban} plugin={plugin} text={t.blockedCall(step.blocked.reason)} />
      </div>
    );
  }
  return null;
}

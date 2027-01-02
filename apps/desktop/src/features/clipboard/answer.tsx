import { useTranslation } from 'react-i18next';
import { useEffect, useRef } from 'react';
import { Button } from '@atd/ui/components/button';
import { Kbd } from '@atd/ui/components/kbd';
import { Textarea } from '@atd/ui/components/textarea';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Copy, LoaderCircle, RotateCcw, X } from 'lucide-react';
import { IconButton } from '../../components/icon-button';
import type { CommandState } from './use-command';
import { valuesSummary } from '../../client/agent/command-arguments';
import { Brand } from './shared';
import { ClipDock } from './clipboard-actions';

export function Answer({ state }: { state: CommandState }) {
  const { t, i18n } = useTranslation('clipboard');
  const { request, working, text, edit, back, start } = state;
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (working) return;
    const area = field.current;
    area?.focus({ preventScroll: true });
    area?.setSelectionRange(0, 0);
    area?.scrollIntoView({ block: 'nearest' });
  }, [working]);
  if (!request) return null;
  const { command, item, values } = request;
  const name = command.name;
  const parameter = valuesSummary(command, values);
  return (
    <ScrollArea type="hover" scrollHideDelay={0} className="flex-1" scrollShadow gutter="none">
      <section className="answer-card">
        <div className="meta">
          {item.source}
          <span>·</span>
          {new Date(item.copiedAt).toLocaleString(i18n.language)}
          <div className="ml-auto" />
          <IconButton
            label={working ? t('cancelRun') : t('closeAnswer')}
            size="icon-xs"
            onClick={back}
          >
            <X />
          </IconButton>
        </div>
        <p className="original">{request.original ?? item.title}</p>
        <div className="command-label">
          <Brand />
          <strong>{name}</strong>
          {parameter && <span className="text-muted-foreground">·　{parameter}</span>}
          {!working && (
            <IconButton
              className="ml-auto"
              label={t('retry')}
              size="icon-xs"
              onClick={() => start(request)}
            >
              <RotateCcw />
            </IconButton>
          )}
        </div>
        {state.problem ? (
          <p role="alert" className="ready">
            {state.problem}
          </p>
        ) : working ? (
          <output className="ready">
            <LoaderCircle className="size-4 animate-spin" />
            {t('running', { name })}
          </output>
        ) : (
          <Textarea
            ref={field}
            aria-label={t('edit')}
            value={text ?? ''}
            onChange={(e) => edit(e.target.value)}
            className="answer"
            autoSize={false}
          />
        )}
      </section>
    </ScrollArea>
  );
}

export function AnswerBar({ state }: { state: CommandState }) {
  const { t } = useTranslation('clipboard');
  const disabled = !state.text?.trim();
  return (
    <ClipDock
      left={
        <Button variant="glass" className="add-task glass-interactive" onClick={state.back}>
          {state.working ? t('cancelRun') : t('back')}
          <Kbd>Esc</Kbd>
        </Button>
      }
    >
      {!state.working && (
        <>
          <IconButton
            variant="glass-ghost"
            label={t('copyAnswer')}
            onClick={state.copy}
            disabled={disabled}
          >
            <Copy />
          </IconButton>
          <span className="dock-divider" />
          <Button
            className="paste-action"
            variant="glass-ghost"
            disabled={disabled}
            onClick={state.insert}
          >
            {t('insert')}
            <Kbd>⌘ ↵</Kbd>
          </Button>
        </>
      )}
    </ClipDock>
  );
}

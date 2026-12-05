import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, Puzzle } from 'lucide-react';
import { Alert, AlertDescription } from '@atd/ui/components/alert';
import { Button } from '@atd/ui/components/button';
import { Input } from '@atd/ui/components/input';
import { Label } from '@atd/ui/components/label';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { cn } from '@atd/ui/lib/utils';
import { CommandSchema, type CommandDefinition } from '../../client/agent/command-schema';
import { parse } from '../../client/agent/validation';
import type { SettingsSnapshot } from '../../client/settings-contract';
import type { AgentTask } from '../../client/agent/task-schema';
import { agentApi } from '../agent/use-agent';
import { showErrorToast } from '../../components/toast-store';
import { messageOf } from '../../lib/errors';
import { CommandEditorFooter } from './command-editor-footer';
import { InputResultSettings } from './input-result-settings';
import { InstructionEditor } from './instruction-editor';
import { FieldError } from './field-error';
import { EditorSubpage } from './command-editor-subpages';
import { useShownSubpage, type EditorSubpages } from './command-routes';
import { ParameterList } from './parameter-list';
import { PluginShortcutSuggestion } from './plugin-shortcut-suggestion';
import { LAUNCH_GROUP_ID, LaunchSettings } from './launch-settings';
import { withExistingPins } from './shortcut-drafts';
import { RunSettings } from './run-settings';
import { errorId, useCommandProblems, useRegistrationError } from './use-command-problems';
import { SettingsGroup } from '../settings/settings-group';
import { SettingsHeading } from '../settings/settings-heading';
import { useSettingsUnsavedChanges } from '../settings/settings-unsaved-changes';

/**
 * A command as the unsaved-changes check compares it: allowed tools are a set, not a list, and no
 * adjustment suggestions read the same whether the list is empty or absent.
 */
function comparable(command: CommandDefinition): string {
  return JSON.stringify({
    ...command,
    tools: command.tools.toSorted(),
    adjustments: command.adjustments ?? [],
  });
}

export function CommandEditor({
  initial,
  expectedRevision,
  settings,
  tasks,
  subpages,
  section,
  onSaved,
  onCancel,
  onDuplicate,
}: {
  initial: CommandDefinition;
  expectedRevision: number;
  settings: SettingsSnapshot | null;
  /** Snapshot tasks: the conversations instructions can mention. */
  tasks: readonly AgentTask[];
  subpages: EditorSubpages;
  /** The group to scroll to as the editor opens, such as its shortcuts from the command list. */
  section?: 'shortcuts' | undefined;
  onSaved: () => void;
  onCancel: () => void;
  /** Duplicate to Personal, offered in place of saving when `initial` belongs to a plugin. */
  onDuplicate: () => void;
}) {
  const { t } = useTranslation('commands');
  // A plugin command is shown, never edited: the fieldset below disables every control.
  const plugin = initial.pluginId;
  // A plugin command that does not prompt (runs in its plugin, opens a view or a surface) has no
  // Personal copy, so its page has no action bar.
  const bar = !plugin || initial.dispatch === undefined;
  const [draft, setDraft] = useState(initial);
  // What the draft started from: the opened command, or the latest version after a reload.
  const [baseline, setBaseline] = useState(initial);
  // Commands are plain data, so their JSON tells an edit apart; a plugin's is never edited.
  useSettingsUnsavedChanges(!plugin && comparable(draft) !== comparable(baseline));
  const [baseRevision, setBaseRevision] = useState(expectedRevision);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [inputOptionsOpen, setInputOptionsOpen] = useState(false);
  const problems = useCommandProblems(draft, settings);
  const registrationError = useRegistrationError(draft);
  const nameError = problems.text('name');
  const errorMessage = useRef<HTMLDivElement>(null);
  function showError(message: string) {
    setError(message);
    if (message)
      requestAnimationFrame(() => errorMessage.current?.scrollIntoView({ block: 'nearest' }));
  }
  async function save() {
    // Save stays enabled while a request is in flight (focus stays on it); repeats are ignored.
    if (pending) return;
    setError('');
    // Field problems show under their fields; what remains here concerns the whole command.
    if (!problems.check()) return;
    try {
      parse(CommandSchema, draft);
    } catch (error) {
      showError(messageOf(error));
      return;
    }
    setPending(true);
    try {
      await agentApi().saveCommand(draft, baseRevision);
      onSaved();
    } catch (error) {
      // A revision conflict has to stay inline: the reload control lives next to this error.
      showError(messageOf(error));
    }
    setPending(false);
  }
  async function reload() {
    try {
      const current = (await agentApi().get()).commands.find((command) => command.id === draft.id);
      if (!current) {
        showErrorToast(t('editor.deletedError'));
        return;
      }
      setDraft(current);
      setBaseline(current);
      setBaseRevision(current.revision);
      setError('');
    } catch (error) {
      showErrorToast(error);
    }
  }
  const shown = useShownSubpage(draft, subpages);
  useEffect(() => {
    if (section !== 'shortcuts') return;
    requestAnimationFrame(() =>
      document.getElementById(`${LAUNCH_GROUP_ID}-title`)?.scrollIntoView({ block: 'start' }),
    );
  }, [section]);
  if (shown)
    return (
      <EditorSubpage
        shown={shown}
        draft={draft}
        setDraft={setDraft}
        problems={problems}
        subpages={subpages}
        settings={settings}
      />
    );
  return (
    <section className="command-editor" aria-label={t('editor.label')} data-figma-node="348:799">
      <SettingsHeading
        title={
          plugin
            ? t('editor.viewTitle')
            : baseRevision
              ? t('editor.editTitle')
              : t('editor.newTitle')
        }
        subpage
        backLabel={t('editor.back')}
      />
      <ScrollArea
        className="settings-page-scroll"
        viewportClassName={cn(bar && 'overlay-footer-fade')}
        gutter="none"
        scrollShadow
      >
        {/* A plugin's suggested shortcut takes a decision, so it sits outside the read-only fields. */}
        <div className="editor-fields settings-groups min-w-0 p-0.75">
          {plugin && (
            <Alert role="note">
              <Puzzle />
              {/* Only a command with a Personal copy (the action bar's Duplicate) can be customized. */}
              <AlertDescription>
                {t(bar ? 'editor.pluginNotice' : 'editor.pluginRunNotice', { plugin })}
              </AlertDescription>
            </Alert>
          )}
          {plugin && <PluginShortcutSuggestion command={draft} settings={settings} />}
          <fieldset disabled={Boolean(plugin)} className="editor-fields settings-groups min-w-0">
            <div className="field-columns aligned-fields">
              <div className="settings-field">
                <Label htmlFor="command-name">{t('editor.name')}</Label>
                {/* One grid row with the error, so the fields beside it stay aligned. */}
                <div className="flex flex-col gap-2">
                  <Input
                    id="command-name"
                    value={draft.name}
                    maxLength={120}
                    placeholder={t('editor.namePlaceholder')}
                    aria-invalid={Boolean(nameError) || undefined}
                    aria-describedby={nameError ? errorId('name') : undefined}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    onBlur={() => problems.recheck('name')}
                  />
                  {nameError && <FieldError id={errorId('name')}>{nameError}</FieldError>}
                </div>
              </div>
              <div className="settings-field">
                <Label htmlFor="command-description">{t('editor.description')}</Label>
                <Input
                  id="command-description"
                  value={draft.description}
                  maxLength={500}
                  placeholder={t('editor.descriptionPlaceholder')}
                  onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                />
              </div>
            </div>
            <SettingsGroup
              id="command-instructions"
              title={t('instruction.title')}
              description={t('instruction.hint')}
            >
              <InstructionEditor
                command={draft}
                onChange={setDraft}
                onNormalize={(instructions) => {
                  setDraft((current) => ({ ...current, instructions }));
                  setBaseline((current) => ({ ...current, instructions }));
                }}
                readOnly={Boolean(plugin)}
                tasks={tasks}
                error={problems.text('instructions')}
                onBlur={() => problems.recheck('instructions')}
                onConfigureSource={(source) => {
                  setInputOptionsOpen(true);
                  requestAnimationFrame(() => {
                    const control = document.getElementById(
                      source === 'input' ? 'command-source' : `input-${source}`,
                    );
                    control?.scrollIntoView({ block: 'nearest' });
                    control?.focus();
                  });
                }}
              />
            </SettingsGroup>
            <ParameterList
              parameters={draft.parameters}
              onChange={(parameters) => {
                // A removed parameter takes its pinned values with it.
                const shortcuts = withExistingPins(draft.shortcuts, parameters);
                const next = { ...draft, parameters, shortcuts };
                setDraft(next);
                // Reordering or removing is what fixes a parameter problem, so check it again then.
                problems.recheck('parameters', next);
                problems.recheckShortcuts(next);
              }}
              onOpen={(key) => subpages.open({ page: 'parameter', key })}
              error={problems.text('parameters')}
            />
            <InputResultSettings
              command={draft}
              onChange={(next) => {
                setDraft(next);
                problems.recheckShortcuts(next);
              }}
              optionsOpen={inputOptionsOpen}
              onOptionsOpenChange={setInputOptionsOpen}
              error={problems.text('input')}
              onBlur={() => problems.recheck('input')}
            />
            <LaunchSettings
              command={draft}
              onChange={setDraft}
              shortcuts={{
                onChange: (shortcuts) => {
                  const next = { ...draft, shortcuts };
                  setDraft(next);
                  problems.recheckShortcuts(next);
                },
                onOpen: (id) => subpages.open({ page: 'shortcut', id }),
                problem: problems.shortcutText,
                registrationError,
              }}
            />
            <RunSettings command={draft} onChange={setDraft} settings={settings} />
            {error && (
              <div ref={errorMessage} className="space-y-2">
                <p role="alert" className="settings-inline-error">
                  <CircleAlert aria-hidden />
                  {error}
                </p>
                {baseRevision > 0 && (
                  <Button variant="outline" onClick={() => void reload()}>
                    {t('editor.reload')}
                  </Button>
                )}
              </div>
            )}
          </fieldset>
        </div>
      </ScrollArea>
      {bar && (
        <CommandEditorFooter
          commandId={draft.id}
          plugin={Boolean(plugin)}
          pending={pending}
          saved={baseRevision > 0}
          onDuplicate={onDuplicate}
          onCancel={onCancel}
          onSave={() => void save()}
        />
      )}
    </section>
  );
}

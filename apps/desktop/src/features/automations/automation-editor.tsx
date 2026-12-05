import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, Sparkles } from 'lucide-react';
import {
  AutomationDraftSchema,
  parse,
  type AutomationDraft,
  type AutomationItem,
  type FolderRef,
} from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import type { CommandDefinition } from '../../client/agent/command-schema';
import { AutomationConflictError } from '../../client/automations-contract';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { showErrorToast } from '../../components/toast-store';
import { BarAction } from '../../components/bar-action';
import { useActionFooter } from '../../components/use-overlay-footer';
import { messageOf } from '../../lib/errors';
import { SettingsHeading } from '../settings/settings-heading';
import { useSettingsUnsavedChanges } from '../settings/settings-unsaved-changes';
import { ActionFields } from './action-fields';
import { authorizeComputer } from './computer-authorize';
import { ComputerHoldNotice } from './computer-hold-notice';
import { ComputerScopeFields } from './computer-scope-fields';
import { comparable, draftOf, savedDraft, type DraftPatch } from './automation-draft';
import { failureWords, folderNameOf, runBlockWords } from './automation-words';
import { DeliveryFields } from './delivery-fields';
import { NAME_INPUT_ID, NameField } from './name-field';
import { PermissionFields } from './permission-fields';
import { PluginAutomationFacts } from './plugin-automation-facts';
import { PolicyFields } from './policy-fields';
import { RunNowButton } from './run-now-button';
import { AutomationStatusNotice } from './status-notice';
import { TRIGGER_ERROR_ID, TriggerFields } from './trigger-fields';
import { useAutomationAiSession } from './use-automation-ai-session';
import { useAutomationProblems } from './use-automation-problems';
import { automationsBridge, startRun, useTriggerPreview } from './use-automations';

/**
 * What follows a save: running the saved automation now, or authorizing its computer scope
 * (`authorizeAndEnable` switches it back on once authorized, as the draft had it).
 */
export type SaveFollowUp = 'run' | 'authorize' | 'authorizeAndEnable';

/**
 * The editor of one automation (`saved`), or of a new one until it is saved: its name, when it
 * runs, what it does, what its unattended runs may do, how they run and how results reach the
 * person. Save checks the fields first, and a trigger the service's preview refuses; a revision
 * conflict stays inline with Reload. Run now runs the saved automation; with unsaved edits, or
 * before the first save, it saves and then runs, which is how a new automation is tried out.
 * Create or Edit with AI hands the work to a new panel session, as the command editor's does.
 * A plugin's automation shows its plugin's name, trigger and action read-only, without computer
 * use, and is set up by saving the rest.
 */
export function AutomationEditor({
  initial,
  start,
  saved,
  unavailable,
  settings,
  automations,
  commands,
  onCancel,
  onDuplicate,
  onSaved,
}: {
  initial: AutomationDraft;
  /**
   * What the editor opens with when it differs from `initial`, which unsaved changes are then
   * measured against: turning a finished one-time automation back on opens it switched on.
   */
  start?: AutomationDraft;
  /** The saved automation as the list has it now; null for a draft. */
  saved: AutomationItem | null;
  /** The saved automations cannot be read: nothing runs. */
  unavailable: boolean;
  settings: SettingsSnapshot | null;
  /** Every automation, for a chain trigger's choices and names; null until read. */
  automations: readonly AutomationItem[] | null;
  /** Saved commands, for a command action. */
  commands: readonly CommandDefinition[];
  onCancel: () => void;
  /** Opens a copy of the person's own; a plugin's automation offers it to change what it keeps. */
  onDuplicate: (item: AutomationItem) => void;
  /** After a save; `then` asks for the saved automation to run now, or to be authorized. */
  onSaved: (item: AutomationItem, then?: SaveFollowUp) => void;
}) {
  const { t } = useTranslation('automations');
  const automationId = saved?.automation.id ?? null;
  const [draft, setDraft] = useState(start ?? initial);
  // The draft as of the last change, for answers that land after other edits (a folder pick
  // while the modeless open panel stays up): they apply to it, never to an older render's draft.
  const latest = useRef(start ?? initial);
  // What the draft started from: the opened automation, or the latest one after a reload.
  const [baseline, setBaseline] = useState(initial);
  const [revision, setRevision] = useState(saved?.automation.revision ?? 0);
  // Bumped by a reload, which remounts the fields: their own text (an interval's number, the
  // file patterns) and what they kept per kind then start again from the reloaded draft.
  const [generation, setGeneration] = useState(0);
  const dirty = comparable(draft) !== comparable(baseline);
  useSettingsUnsavedChanges(dirty);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ text: string; conflict: boolean } | null>(null);
  // Folders picked here, by id. A folder saved earlier is named by the automations' statuses,
  // which leave out the name of one that is no longer registered.
  const [picked, setPicked] = useState<Readonly<Record<string, string>>>({});
  const folderName = (id: string) => picked[id] ?? folderNameOf(automations, id);
  const fromPlugin = saved?.automation.createdBy === 'plugin';
  const problems = useAutomationProblems(
    draft,
    commands,
    folderName,
    fromPlugin ? ['folders'] : undefined,
  );
  const preview = useTriggerPreview(draft.trigger, automationId);
  const footerRef = useActionFooter<HTMLElement>();
  const failureRef = useRef<HTMLDivElement>(null);
  // The panel session edits the saved automation with the agent's tools, not this draft.
  const startSession = useAutomationAiSession();

  function change(next: AutomationDraft) {
    latest.current = next;
    setDraft(next);
    problems.recheck(next);
  }
  const patch: DraftPatch = (update) => change(update(latest.current));
  const set = (part: Partial<AutomationDraft>) => change({ ...latest.current, ...part });
  function learnFolders(folders: readonly FolderRef[]) {
    setPicked((current) => ({
      ...current,
      ...Object.fromEntries(folders.map((folder) => [folder.id, folder.name])),
    }));
  }
  function showFailure(next: { text: string; conflict: boolean }) {
    setFailure(next);
    requestAnimationFrame(() => failureRef.current?.scrollIntoView({ block: 'nearest' }));
  }
  async function save(then?: SaveFollowUp) {
    // Save stays enabled while a request is in flight (focus stays on it); repeats are ignored.
    if (pending) return;
    setFailure(null);
    if (!problems.check()) return;
    // The service refuses a trigger its preview refused; the trigger section says why.
    if (preview.preview?.problem && !preview.pending) {
      document.getElementById(TRIGGER_ERROR_ID)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    let checked: AutomationDraft;
    let follow = then;
    try {
      // The service refuses a switched-on computer automation its grant does not cover, so one
      // saved for authorizing is saved off and switched on after the grant (`authorizeAndEnable`).
      const off = then === 'authorize' && Boolean(draft.policy.computer);
      checked = parse(AutomationDraftSchema, {
        ...savedDraft(draft, commands),
        ...(off ? { enabled: false } : {}),
      });
      if (off && draft.enabled) follow = 'authorizeAndEnable';
    } catch (error) {
      showFailure({ text: messageOf(error), conflict: false });
      return;
    }
    setPending(true);
    try {
      const bridge = automationsBridge();
      const item = automationId
        ? await bridge.update(automationId, revision, checked)
        : await bridge.create(checked);
      setPending(false);
      onSaved(item, follow);
    } catch (error) {
      setPending(false);
      showFailure(
        error instanceof AutomationConflictError
          ? { text: t('editor.conflict'), conflict: true }
          : { text: failureWords(error, t), conflict: false },
      );
    }
  }
  async function reload() {
    if (!automationId) return;
    try {
      const current = await automationsBridge().get(automationId);
      const next = draftOf(current.automation);
      latest.current = next;
      setDraft(next);
      setBaseline(next);
      setRevision(current.automation.revision);
      setFailure(null);
      problems.recheck(next);
      setGeneration((value) => value + 1);
      // Reload leaves with the error it answered; the form's first field takes the focus.
      requestAnimationFrame(() => document.getElementById(NAME_INPUT_ID)?.focus());
    } catch (error) {
      showErrorToast(error);
    }
  }
  const busy = {
    'aria-disabled': pending || undefined,
    className: 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
  };
  return (
    <section className="command-editor automation-editor" aria-label={t('editor.label')}>
      <SettingsHeading
        title={automationId ? t('editor.editTitle') : t('editor.newTitle')}
        subpage
        backLabel={t('editor.back')}
      />
      <ScrollArea
        className="settings-page-scroll"
        viewportClassName="overlay-footer-fade"
        gutter="none"
        scrollShadow
      >
        <div key={generation} className="editor-fields settings-groups min-w-0 p-0.75">
          {saved && <AutomationStatusNotice status={saved.status} />}
          {saved && <ComputerHoldNotice item={saved} />}
          {saved && fromPlugin ? (
            <PluginAutomationFacts
              item={saved}
              automations={automations}
              commands={commands}
              preview={preview}
              onDuplicate={onDuplicate}
            />
          ) : (
            <>
              <NameField
                name={draft.name}
                error={problems.text('name')}
                onChange={(name) => set({ name })}
              />
              <TriggerFields
                trigger={draft.trigger}
                onChange={(trigger) => set({ trigger })}
                patch={patch}
                automationId={automationId}
                automations={automations}
                folderName={folderName}
                onFoldersPicked={learnFolders}
                problems={problems}
                preview={preview}
              />
              <ActionFields
                action={draft.action}
                trigger={draft.trigger}
                onChange={(action) => set({ action })}
                patch={patch}
                commands={commands}
                problems={problems}
              />
            </>
          )}
          <PermissionFields
            draft={draft}
            onChange={change}
            patch={patch}
            folderName={folderName}
            onFoldersPicked={learnFolders}
            problems={problems}
          />
          {!fromPlugin && (
            <ComputerScopeFields
              draft={draft}
              onChange={change}
              saved={saved}
              dirty={dirty}
              pending={pending}
              // Unsaved edits are saved first: an authorization covers only what is saved.
              onSaveAndAuthorize={() =>
                saved && !dirty ? authorizeComputer(saved, t) : void save('authorize')
              }
            />
          )}
          <PolicyFields draft={draft} onChange={change} settings={settings} commands={commands} />
          <DeliveryFields delivery={draft.delivery} onChange={(delivery) => set({ delivery })} />
          {failure && (
            <div ref={failureRef} className="space-y-2">
              <p role="alert" className="settings-inline-error">
                <CircleAlert aria-hidden />
                {failure.text}
              </p>
              {failure.conflict && (
                <Button variant="outline" onClick={() => void reload()}>
                  {t('editor.reload')}
                </Button>
              )}
            </div>
          )}
        </div>
      </ScrollArea>
      <footer ref={footerRef} className="editor-footer overlay-footer">
        <div>
          <BarAction
            type="button"
            variant="glass"
            disabled={!window.desktop?.settings}
            {...busy}
            icon={<Sparkles data-icon="inline-start" />}
            label={saved ? t('session.triggerEdit') : t('session.trigger')}
            onClick={() => {
              if (pending) return;
              const automation = saved?.automation;
              void startSession(automation ? { id: automation.id, name: automation.name } : null);
            }}
          />
          {saved && !dirty ? (
            <RunNowButton
              variant="glass"
              label={t('editor.runNow')}
              reason={runBlockWords(saved.status, unavailable, t)}
              busy={pending}
              onRun={() => startRun(saved, t)}
            />
          ) : (
            <RunNowButton
              variant="glass"
              label={t('editor.saveAndRun')}
              reason={null}
              busy={pending}
              onRun={() => void save('run')}
            />
          )}
        </div>
        <div>
          <Button
            variant="glass"
            {...busy}
            onClick={() => {
              if (!pending) onCancel();
            }}
          >
            {t('editor.cancel')}
          </Button>
          <Button {...busy} aria-busy={pending || undefined} onClick={() => void save()}>
            {pending ? t('editor.saving') : automationId ? t('editor.save') : t('editor.create')}
          </Button>
        </div>
      </footer>
    </section>
  );
}

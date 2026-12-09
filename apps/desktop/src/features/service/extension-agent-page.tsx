import { useId, type ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SubagentPermissions } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Skeleton } from '@atd/ui/components/skeleton';
import {
  FieldsPlaceholder,
  ItemsPlaceholder,
  LoadingPlaceholder,
  TextPlaceholder,
} from '../../components/loading-placeholder';
import { EMPTY_AGENT_DRAFT, agentDraftOf, type AgentInput } from './extension-agent-draft';
import { AgentForm } from './extension-agent-form';
import { AgentPermissionsSection } from './extension-agent-permissions-section';
import {
  ExtensionDetailFields,
  ExtensionDetailFieldsPlaceholder,
  ExtensionDetailText,
  ExtensionLoadError,
} from './extension-detail-fields';
import { ExtensionPage } from './extension-page';
import { ExtensionRemoveButton } from './extension-remove-dialog';
import { ROLE_TOOLS, type ExtensionAgentRow } from './extension-rows';

export type { AgentInput } from './extension-agent-draft';

/**
 * Subagent sub-page. `name` null is the add page (a Personal agent); a name is that subagent's
 * details: an editable form for a Personal markdown agent (`~/.atd/agents`, saved by overwriting
 * its file) and read-only facts for an installed plugin's, all with its permissions for later
 * runs, which a plugin's agent may override too. A plugin's agent offers Duplicate to Personal to
 * change the rest; a Personal agent offers Delete, which removes its file after a confirmation. A
 * name not in `rows` shows as loading until the catalog arrives (`rows` null) and as missing once
 * it has, since a loaded catalog may be empty.
 * The root leaves the page after a successful save, so it stays on a failure for repair.
 */
export function AgentPage({
  name,
  rows,
  pluginName,
  backLabel,
  connected,
  busy,
  onBack,
  onSave,
  onPermissions,
  onStartAi,
  onDuplicate,
  onDelete,
}: {
  name: string | null;
  /** The subagent catalog; null until its first read arrives. */
  rows: readonly ExtensionAgentRow[] | null;
  /** The contributing plugin, named as a read-only agent's source. */
  pluginName: string;
  backLabel: string;
  connected: boolean;
  busy: boolean;
  onBack: () => void;
  onSave: (input: AgentInput) => Promise<boolean>;
  onPermissions: (name: string, permissions: SubagentPermissions | null) => Promise<boolean>;
  onStartAi: (target: string | null) => void;
  onDuplicate: () => void;
  /** Deletes the Personal agent once the confirmation is accepted. */
  onDelete: () => void;
}) {
  const { t } = useTranslation('settings');
  const formId = useId();
  const locked = !connected || busy;
  // A save in flight keeps Save focusable (`aria-busy`) and ignores another submit.
  const save = (input: AgentInput) => {
    if (!busy) void onSave(input);
  };
  const actions = (submitLabel: string, remove: ReactNode = null) => (
    <>
      {remove}
      <Button type="button" variant="glass" onClick={onBack}>
        {t('extensions.cancel')}
      </Button>
      <Button
        type="submit"
        form={formId}
        disabled={!connected}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        className="aria-disabled:opacity-50"
      >
        {submitLabel}
      </Button>
    </>
  );

  if (name === null) {
    const title = t('extensions.addSubagent');
    return (
      <ExtensionPage
        label={title}
        title={title}
        description={t('extensions.agentPage.addDescription')}
        backLabel={backLabel}
        ai={{
          label: t('extensions.createWithAi'),
          disabled: locked,
          onClick: () => onStartAi(null),
        }}
        actions={actions(t('extensions.agentPage.create'))}
      >
        <AgentForm
          formId={formId}
          initial={EMPTY_AGENT_DRAFT}
          takenNames={(rows ?? []).map((row) => row.name)}
          customized={false}
          disabled={locked}
          onSubmit={save}
        />
      </ExtensionPage>
    );
  }

  const row = rows?.find((entry) => entry.name === name);
  if (!row)
    return (
      <ExtensionPage
        label={name}
        title={name}
        loadingDescription={!rows}
        loadingFooter={!rows}
        backLabel={backLabel}
      >
        {rows ? (
          <ExtensionLoadError message={t('extensions.detailMissing')} />
        ) : (
          // Mirrors Personal `AgentPage`: source fact, 2-col name/description, Tools 5-card grid,
          // model input, multiline system prompt textarea, and permissions section.
          <LoadingPlaceholder label={t('extensions.detailLoading')} className="gap-5">
            <ExtensionDetailFieldsPlaceholder count={1} />
            <div className="editor-fields">
              <div className="field-columns aligned-fields">
                <div className="settings-field">
                  <TextPlaceholder width="third" className="w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
                <div className="settings-field">
                  <TextPlaceholder width="twoFifths" className="w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              </div>
              <section className="settings-field">
                <TextPlaceholder width="quarter" />
                <ItemsPlaceholder
                  count={ROLE_TOOLS.length}
                  size="sm"
                  variant="outline"
                  media="none"
                  trailing="switch"
                  listClassName="run-settings-tools"
                  rowClassName="grid grid-cols-[minmax(0,1fr)_auto]"
                />
              </section>
              <FieldsPlaceholder count={1} />
              <div className="settings-field">
                <TextPlaceholder width="third" />
                <Skeleton className="h-54 w-full" />
              </div>
            </div>
            <section className="settings-field">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <TextPlaceholder width="full" className="w-24" />
                <Skeleton className="h-8 w-36 shrink-0 rounded-2xl" />
              </div>
              <ExtensionDetailFieldsPlaceholder count={2} />
            </section>
          </LoadingPlaceholder>
        )}
      </ExtensionPage>
    );

  const page = {
    label: row.name,
    title: row.name,
    badge: row.enabled
      ? { label: t('extensions.stateEnabled'), tone: 'on' as const }
      : { label: t('extensions.stateDisabled'), tone: 'off' as const },
    description: row.description || t('extensions.detailNoDescription'),
    backLabel,
  };
  const permissions = (
    <AgentPermissionsSection
      row={row}
      disabled={!connected}
      pending={busy}
      onPermissions={onPermissions}
    />
  );

  if (row.readOnly)
    return (
      <ExtensionPage
        {...page}
        actions={
          <Button type="button" variant="glass" disabled={locked} onClick={onDuplicate}>
            <Copy data-icon="inline-start" />
            {t('extensions.plugins.item.duplicate')}
          </Button>
        }
      >
        <ExtensionDetailFields
          fields={[
            {
              label: t('extensions.detailSource'),
              value: pluginName,
            },
            {
              label: t('extensions.detailModel'),
              value: row.model || t('extensions.agentTaskModel'),
              mono: Boolean(row.model),
            },
          ]}
        />
        {permissions}
        <ExtensionDetailText label={t('extensions.agentSystemPrompt')} value={row.systemPrompt} />
      </ExtensionPage>
    );

  return (
    <ExtensionPage
      {...page}
      ai={{
        label: t('extensions.editWithAi'),
        disabled: locked,
        onClick: () => onStartAi(row.name),
      }}
      actions={actions(
        t('extensions.agentPage.save'),
        <ExtensionRemoveButton
          name={row.name}
          label={t('extensions.delete')}
          title={t('extensions.deleteTitle', { name: row.name })}
          description={t('extensions.deleteAgentDescription')}
          disabled={locked}
          onConfirm={onDelete}
        />,
      )}
    >
      <ExtensionDetailFields
        fields={[
          {
            label: t('extensions.detailSource'),
            value: t('extensions.sourceAtdAgents'),
            mono: true,
          },
        ]}
      />
      <AgentForm
        key={row.name}
        formId={formId}
        initial={agentDraftOf(row)}
        takenNames={null}
        customized={row.customized}
        disabled={locked}
        onSubmit={save}
      />
      {permissions}
    </ExtensionPage>
  );
}

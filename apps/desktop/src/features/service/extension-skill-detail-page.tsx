import { Suspense, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { wireServiceBridge } from '../../lib/bridge-cache';
import { messageOf } from '../../lib/errors';
import { lazyWithPreload } from '../../lib/lazy-with-preload';
import { queryClient } from '../../lib/query-client';
import {
  ExtensionDetailFields,
  ExtensionLoadError,
  type DetailField,
} from './extension-detail-fields';
import { asSkillDetail, type ExtensionSkillDetail } from './extension-detail-rows';
import { ExtensionPage } from './extension-page';
import { ExtensionRemoveButton } from './extension-remove-dialog';
import { skillSourceLabelKey, type ExtensionSkillRow } from './extension-rows';
import { SkillBuiltinStatus } from './extension-skill-builtin';
import { SkillDetailPlaceholder, SkillFilesFallback } from './extension-skill-placeholder';
import { serviceListKeys } from './use-service';

// The file browser brings a tree, a diff renderer, and Markdown; the page starts loading them as
// it opens, alongside the skill's details, so the files usually render without a loading frame.
const { Component: SkillFiles, preload: preloadSkillFiles } = lazyWithPreload(() =>
  import('./extension-skill-files').then((module) => module.SkillFiles),
);

type Loaded = { key: string; detail: ExtensionSkillDetail | null } | { key: string; error: string };

/**
 * Reads one skill's record and folder listing through the shared renderer query cache keyed by
 * `(name, revision)` so revisiting an unchanged skill renders on frame 0 without placeholder
 * jitter, while updates or restores with a new revision load fresh files.
 */
function useSkillDetail(name: string | null, revision: string) {
  const bridge = window.desktop?.service;
  useEffect(() => {
    if (name !== null && bridge) void preloadSkillFiles();
  }, [bridge, name]);

  const { data, error, refetch } = useQuery(
    {
      queryKey: serviceListKeys.skill(name ?? '', revision),
      queryFn: async () => {
        if (!bridge || name === null)
          throw new Error('Open the desktop app to manage the service.');
        wireServiceBridge(bridge);
        return asSkillDetail(await bridge.skill(name));
      },
      enabled: name !== null && Boolean(bridge),
      gcTime: Infinity,
      meta: { errorToast: false },
    },
    queryClient,
  );
  const key = name === null ? null : `${name}\n${revision}`;
  const loaded: Loaded | null =
    key === null
      ? null
      : data !== undefined
        ? { key, detail: data }
        : error
          ? { key, error: messageOf(error) }
          : null;
  return { loaded, retry: () => void refetch() };
}

/**
 * Edit with AI hands the skill to a panel session running create-skill, whose file tools may
 * write only under the product home catalog `<atdHome>/skills` (agent-service `service-fs.ts`
 * `confined`), which is exactly where `sourceKind: 'atd'` skills live, built-in copies included
 * (Restore brings a built-in back). Installed local, npm and Git copies and `~/.agents/skills`
 * are outside that root, so the session could not change them and the button stays hidden.
 */
function aiCanEdit(row: ExtensionSkillRow): boolean {
  return row.sourceKind === 'atd' && !row.readOnly;
}

/**
 * One skill's details page: its state and built-in status, where it comes from, how a run may
 * load it, and its folder's files. Restore stays in the row's More menu and updates belong to the
 * plugin. A Personal skill offers Delete, which removes its files after a confirmation; a read-only
 * skill (an installed or shared plugin's) offers Duplicate to Personal, whose copy can then be
 * edited.
 */
export function SkillDetailPage({
  name,
  rows,
  pluginName,
  connected,
  busy,
  onStartAi,
  onDuplicate,
  onDelete,
}: {
  name: string;
  rows: readonly ExtensionSkillRow[];
  /** The contributing plugin, named in the source of an installed plugin's skill. */
  pluginName: string;
  connected: boolean;
  busy: boolean;
  onStartAi: () => void;
  onDuplicate: () => void;
  /** Deletes the Personal skill once the confirmation is accepted. */
  onDelete: () => void;
}) {
  const { t } = useTranslation('settings');
  const row = rows.find((item) => item.name === name) ?? null;
  const { loaded, retry } = useSkillDetail(row ? row.name : null, row?.revision ?? '');
  const detail = loaded && 'detail' in loaded ? loaded.detail : null;
  // Rows arrive with the catalog; an empty catalog is still loading, a filled one lost the skill.
  const loading = row ? !loaded : !rows.length;
  const failure = !row
    ? rows.length
      ? { message: t('extensions.detailMissing') }
      : null
    : !loaded
      ? null
      : 'error' in loaded
        ? { message: loaded.error, retry }
        : detail
          ? null
          : { message: t('extensions.detailMissing') };
  const sourceKey = row?.system
    ? 'extensions.sourceSystem'
    : skillSourceLabelKey(row?.sourceKind ?? '');
  const fields: DetailField[] =
    row && detail
      ? [
          {
            label: t('extensions.detailSource'),
            // A package or repository says more than the label; a path repeats the location below.
            value: [
              sourceKey ? t(sourceKey) : '',
              row.sourceKind === 'plugin' ? pluginName : '',
              row.sourceKind === 'npm' || row.sourceKind === 'git' ? detail.source : '',
            ]
              .filter(Boolean)
              .join(' · '),
          },
          ...(row.builtin
            ? [
                {
                  label: t('extensions.skillPage.builtin'),
                  value:
                    row.builtin.status === 'current' ? (
                      t('extensions.skillPage.builtinCurrent')
                    ) : (
                      <SkillBuiltinStatus status={row.builtin.status} />
                    ),
                },
              ]
            : []),
          ...(row.revision
            ? [{ label: t('extensions.detailRevision'), value: row.revision, mono: true }]
            : []),
          { label: t('extensions.detailLocation'), value: detail.baseDir, mono: true },
          {
            label: t('extensions.detailInvocation'),
            value: detail.disableModelInvocation
              ? t('extensions.invocationUser')
              : t('extensions.invocationModel'),
          },
          ...(detail.capability.tools.length
            ? [{ label: t('extensions.detailTools'), value: detail.capability.tools.join(', ') }]
            : []),
          ...(detail.license
            ? [{ label: t('extensions.detailLicense'), value: detail.license }]
            : []),
        ]
      : [];
  return (
    <ExtensionPage
      label={t('extensions.skillPage.detailsLabel')}
      title={name}
      badge={
        row
          ? row.enabled
            ? { label: t('extensions.stateEnabled'), tone: 'on' }
            : { label: t('extensions.stateDisabled'), tone: 'off' }
          : null
      }
      description={row ? row.description || t('extensions.detailNoDescription') : undefined}
      loadingDescription={!row && loading}
      backLabel={t('extensions.plugins.page.backToPlugin', { name: pluginName })}
      ai={
        row && aiCanEdit(row)
          ? { label: t('extensions.editWithAi'), disabled: busy || !connected, onClick: onStartAi }
          : null
      }
      actions={
        !row ? null : row.readOnly ? (
          <Button type="button" variant="glass" disabled={busy || !connected} onClick={onDuplicate}>
            <Copy data-icon="inline-start" />
            {t('extensions.plugins.item.duplicate')}
          </Button>
        ) : (
          <ExtensionRemoveButton
            name={row.name}
            label={t('extensions.delete')}
            title={t('extensions.deleteTitle', { name: row.name })}
            description={t('extensions.deleteSkillDescription')}
            disabled={busy || !connected}
            onConfirm={onDelete}
          />
        )
      }
    >
      {failure ? (
        <ExtensionLoadError
          message={failure.message}
          onRetry={'retry' in failure ? failure.retry : undefined}
        />
      ) : loading ? (
        <SkillDetailPlaceholder />
      ) : null}
      <ExtensionDetailFields fields={fields} />
      {row && detail ? (
        <Suspense fallback={<SkillFilesFallback />}>
          {/* A new revision may list other files, so the tree starts over with it. */}
          <SkillFiles
            key={`${row.name}\n${row.revision}`}
            name={row.name}
            files={detail.files}
            truncated={detail.truncated}
          />
        </Suspense>
      ) : null}
    </ExtensionPage>
  );
}

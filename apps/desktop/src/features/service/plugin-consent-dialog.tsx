import { useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  CapabilityPendingRequest,
  PluginModulePermission,
  PluginPermissionGroup,
} from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@atd/ui/components/dialog';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { messageOf } from '../../lib/errors';
import { closeConsent, consentSeq, useConsentAsk, type ConsentAsk } from './plugin-consent-store';
import { usePermissionLabels } from './plugin-permission-labels';
import { PermissionGroups } from './plugin-permission-rows';
import { usePluginConsentMutations } from './use-plugin-consents';

type SwitchAsk = Exclude<ConsentAsk, { kind: 'pending' }>;

/** The rows a switch's ask shows: the modules it grants, the hooks and the resident row. */
function askedGroups(ask: SwitchAsk): PluginPermissionGroup[] {
  return ask.overview.groups.flatMap((group) => {
    const entries = group.entries.filter((entry) =>
      entry.kind === 'module'
        ? ask.modules.includes(entry.module)
        : entry.kind === 'hook'
          ? ask.hooks && entry.reviewed
          : ask.resident,
    );
    return entries.length ? [{ ...group, entries }] : [];
  });
}

/** A waiting request as the one row it asks for. */
function requestGroup(request: CapabilityPendingRequest): PluginPermissionGroup {
  const hosts = request.scope.hosts;
  const entry: PluginModulePermission = {
    kind: 'module',
    module: request.module,
    tier: request.tier,
    ops: request.purposes.map((item) => ({
      op: item.op,
      tier: request.tier,
      purpose: item.purpose,
      ...(hosts && item.op === request.op ? { hosts } : {}),
      reviewed: true,
    })),
    anyHost: false,
    subjects: [],
  };
  return { tier: request.tier, entries: [entry] };
}

function ConsentBody({ ask }: { ask: ConsentAsk }) {
  const { t, i18n } = useTranslation('plugins');
  const labels = usePermissionLabels();
  const mutations = usePluginConsentMutations();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const groups = ask.kind === 'pending' ? [requestGroup(ask.request)] : askedGroups(ask);
  const name = ask.kind === 'pending' ? ask.request.pluginName : ask.overview.pluginName;
  const sensitive = groups.some((group) => group.tier === 'sensitive');
  const gestures =
    ask.kind === 'enable'
      ? ask.overview.groups
          .filter((group) => group.tier === 'gesture')
          .flatMap((group) => group.entries.map((entry) => labels.title(entry)))
      : [];

  async function run(write: () => Promise<unknown>, allowed: boolean) {
    setBusy(true);
    setError('');
    try {
      await write();
      closeConsent(ask, allowed);
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  }
  function allow() {
    if (ask.kind === 'pending')
      return run(() => mutations.answer({ requestId: ask.request.id, decision: 'granted' }), true);
    const { overview, modules, resident } = ask;
    // Hooks need no record: turning the plugin on is what allows them.
    if (!modules.length && !resident) return run(async () => undefined, true);
    return run(
      () =>
        mutations.allow({
          id: overview.pluginId,
          permissionsHash: overview.permissionsHash,
          modules: [...modules],
          ...(resident ? { resident: true } : {}),
        }),
      true,
    );
  }
  function decline() {
    if (ask.kind !== 'pending') return closeConsent(ask, false);
    return run(() => mutations.answer({ requestId: ask.request.id, decision: 'denied' }), false);
  }

  const title =
    ask.kind === 'pending'
      ? t('consent.dialog.pendingTitle', { name })
      : sensitive
        ? t('consent.dialog.sensitiveTitle', { name })
        : t('consent.dialog.grantTitle', { name });
  const description =
    ask.kind === 'pending'
      ? t('consent.dialog.pendingDescription')
      : sensitive
        ? t('consent.dialog.sensitiveDescription')
        : t('consent.dialog.grantDescription');
  const subject = ask.kind === 'pending' ? ask.request.subject : undefined;
  return (
    <>
      <DialogHeader>
        <DialogTitle className="text-pretty whitespace-normal">{title}</DialogTitle>
        <DialogDescription className="text-pretty whitespace-normal">
          {description}
        </DialogDescription>
      </DialogHeader>
      <ScrollArea className="panel-dialog-scroll" gutter="stable" scrollShadow>
        <div className="panel-dialog-body overflow-x-clip">
          <PermissionGroups groups={groups} labels={labels} />
          {subject ? (
            <p className="text-xs text-muted-foreground">
              {t('consent.dialog.subject', { label: subject.label })}
            </p>
          ) : null}
          {ask.kind === 'enable' ? (
            <p className="text-xs text-muted-foreground">
              {gestures.length
                ? t('consent.note.gestures', {
                    list: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
                      gestures,
                    ),
                  })
                : t('consent.note.none')}
            </p>
          ) : null}
          {error ? (
            <p className="settings-inline-error" role="alert">
              <CircleAlert aria-hidden="true" />
              <span>{error}</span>
            </p>
          ) : null}
        </div>
      </ScrollArea>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void decline()}>
          {ask.kind === 'enable'
            ? t('consent.dialog.keepOff')
            : ask.kind === 'allow'
              ? t('consent.dialog.cancel')
              : t('consent.dialog.dontAllow')}
        </Button>
        <Button
          type="button"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={() => void allow()}
        >
          {busy
            ? t('consent.dialog.allowing')
            : ask.kind === 'enable'
              ? t('consent.dialog.allowAndTurnOn')
              : t('consent.dialog.allow')}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * The consent dialog (App / Plugin consent content in the settings form dialog): what turning a
 * plugin on allows, a plugin page switch turned back on, or a plugin call waiting for an answer,
 * by tier. Closing it keeps the plugin off, or leaves a waiting request unanswered.
 */
export function PluginConsentDialog() {
  const ask = useConsentAsk();
  return (
    <Dialog
      open={ask !== null}
      onOpenChange={(open) => {
        if (!open && ask) closeConsent(ask, false);
      }}
    >
      <DialogContent material="backdrop" className="panel-dialog">
        {ask ? <ConsentBody key={consentSeq()} ask={ask} /> : null}
      </DialogContent>
    </Dialog>
  );
}

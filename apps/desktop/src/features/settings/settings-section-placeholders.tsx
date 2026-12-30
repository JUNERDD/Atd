import { Card } from '@atd/ui/components/card';
import { Item, ItemActions, ItemContent, ItemGroup } from '@atd/ui/components/item';
import { Skeleton } from '@atd/ui/components/skeleton';
import {
  ItemsPlaceholder,
  LoadingPlaceholder,
  TextPlaceholder,
  type LineWidth,
} from '../../components/loading-placeholder';
import { DoctorChecksShapes } from '../diagnostics/diagnostics-placeholder';
import { ModelAliasesShapes, ProviderConnectionsShapes } from '../providers/provider-placeholder';
import '../providers/providers.css';
import './about-settings.css';
import { SettingsHeadingPlaceholder } from './settings-heading-placeholder';
import type { SettingsPlaceholderHint } from './settings-placeholder-hint';

const AGENT_ROWS: readonly {
  title: LineWidth;
  description: LineWidth;
  control: 'switch' | 'select';
}[] = [
  { title: 'twoFifths', description: 'threeQuarters', control: 'switch' },
  { title: 'third', description: 'twoThirds', control: 'switch' },
  { title: 'half', description: 'fourFifths', control: 'select' },
  { title: 'twoFifths', description: 'threeFifths', control: 'select' },
];

const PERMISSION_ROWS: readonly { title: LineWidth; description: LineWidth; selected?: boolean }[] =
  [
    { title: 'third', description: 'threeQuarters' },
    { title: 'twoFifths', description: 'fourFifths', selected: true },
    { title: 'third', description: 'twoThirds' },
  ];

const ALLOWLIST_WIDTHS: readonly LineWidth[] = ['twoFifths', 'third'];

/** Matches `GeneralSettings`: overview description over Appearance and Window settings cards. */
export function GeneralSectionPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label}>
      <SettingsHeadingPlaceholder />
      <div className="settings-shortcut-groups">
        <div className="settings-shortcut-group">
          <TextPlaceholder width="quarter" />
          <Card size="sm" className="settings-card">
            <ItemsPlaceholder count={5} size="sm" media="none" inCard />
          </Card>
        </div>
        <div className="settings-shortcut-group">
          <TextPlaceholder width="third" />
          <Card size="sm" className="settings-card">
            <ItemsPlaceholder count={4} size="sm" media="none" inCard />
          </Card>
        </div>
      </div>
    </LoadingPlaceholder>
  );
}

export function PrivacySectionPlaceholder({
  label,
  hint,
}: {
  label: string;
  hint?: SettingsPlaceholderHint | undefined;
}) {
  if (hint === 'telemetry-preview') {
    return (
      <LoadingPlaceholder label={label}>
        <SettingsHeadingPlaceholder
          subpage
          toolbarSlot={
            <>
              <Skeleton className="settings-search-field h-8 rounded-2xl" />
              <Skeleton className="size-8 shrink-0 rounded-2xl" />
            </>
          }
        />
        <div className="settings-shortcut-groups">
          <TelemetryPreviewShapes />
        </div>
      </LoadingPlaceholder>
    );
  }
  return (
    <LoadingPlaceholder label={label}>
      <div className="settings-privacy-summary">
        <Skeleton className="size-9 rounded-xl" />
        <TextPlaceholder width="quarter" />
        <TextPlaceholder width="half" />
      </div>
      <div className="settings-shortcut-groups">
        {(['none', 'icon'] as const).map((media) => (
          <div key={media} className="settings-shortcut-group">
            <TextPlaceholder width="quarter" />
            <Card size="sm" className="settings-card">
              <ItemsPlaceholder count={media === 'none' ? 4 : 2} size="sm" media={media} inCard />
            </Card>
          </div>
        ))}
      </div>
    </LoadingPlaceholder>
  );
}

export function TelemetryPreviewShapes() {
  return (
    <>
      {[3, 2, 4].map((count) => (
        <div key={count} className="settings-shortcut-group">
          <TextPlaceholder width="quarter" />
          <Card size="sm" className="settings-card">
            <ItemsPlaceholder
              count={count}
              size="sm"
              media="icon"
              trailing="none"
              descriptionSize="xs"
              inCard
            />
          </Card>
        </div>
      ))}
    </>
  );
}

/** Matches `AgentSettings` (`ConversationSettings`): heading over one 4-row card (2 switches, 2 selects). */
export function AgentSectionPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label}>
      <SettingsHeadingPlaceholder />
      <div className="settings-shortcut-groups">
        <div className="settings-shortcut-group">
          <TextPlaceholder width="quarter" />
          <Card size="sm" className="settings-card">
            <ItemGroup>
              {AGENT_ROWS.map((row, index) => (
                <Item key={index} asChild size="sm" className="settings-card-row">
                  <li>
                    <ItemContent>
                      <TextPlaceholder slot="item-title" width={row.title} />
                      <TextPlaceholder slot="item-description" width={row.description} />
                    </ItemContent>
                    <ItemActions className="ml-auto shrink-0">
                      {row.control === 'switch' ? (
                        <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
                      ) : (
                        <Skeleton className="h-7 w-28 shrink-0 rounded-2xl" />
                      )}
                    </ItemActions>
                  </li>
                </Item>
              ))}
            </ItemGroup>
          </Card>
        </div>
      </div>
    </LoadingPlaceholder>
  );
}

/**
 * Matches `ProviderSettingsForm`: overview heading with search + Add button, Providers/Aliases tab
 * strip, and connection or model-alias rows in `.providers-overview-tab`.
 */
export function ProvidersSectionPlaceholder({
  label,
  hint,
}: {
  label: string;
  hint?: SettingsPlaceholderHint | undefined;
}) {
  return (
    <LoadingPlaceholder label={label}>
      <div className="providers-overview">
        <SettingsHeadingPlaceholder
          toolbarSlot={
            <>
              <Skeleton className="settings-search-field h-8 rounded-2xl" />
              <Skeleton className="h-8 w-28 shrink-0 rounded-2xl" />
            </>
          }
        />
        <div className="flex min-w-0 flex-col gap-2">
          <Skeleton className="h-8 w-44 shrink-0 rounded-2xl" />
          <div className="providers-overview-tab">
            {hint === 'aliases' ? (
              <ModelAliasesShapes count={2} />
            ) : (
              <ProviderConnectionsShapes count={2} />
            )}
          </div>
        </div>
      </div>
    </LoadingPlaceholder>
  );
}

/**
 * Matches `PermissionSettings` + `ShellAllowlistSettings`: 3 radio tier rows followed by the shell
 * allowlist heading, `$` add-entry input bar, and allowlist command rows.
 */
export function PermissionsSectionPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label}>
      <div className="settings-permission-settings">
        <SettingsHeadingPlaceholder />
        <ItemGroup className="settings-permission-options">
          {PERMISSION_ROWS.map((row, index) => (
            <Item
              key={index}
              asChild
              variant={row.selected ? 'muted' : 'outline'}
              size="sm"
              className="settings-permission-option"
            >
              <li>
                <div className="flex min-w-0 flex-1 items-start gap-3.5">
                  <Skeleton className="mt-0.5 size-4 shrink-0 rounded-full" />
                  <ItemContent>
                    <TextPlaceholder slot="item-title" width={row.title} />
                    <TextPlaceholder slot="item-description" width={row.description} />
                  </ItemContent>
                </div>
              </li>
            </Item>
          ))}
        </ItemGroup>
      </div>
      <div className="settings-shell-allowlist">
        <div className="settings-shell-allowlist-heading">
          <TextPlaceholder width="quarter" />
          <TextPlaceholder width="threeFifths" />
        </div>
        <div className="settings-shell-allowlist-form">
          <Skeleton className="h-8 w-full rounded-2xl" />
        </div>
        <ItemGroup className="settings-shell-allowlist-list">
          {ALLOWLIST_WIDTHS.map((width, index) => (
            <Item key={index} asChild variant="outline" size="sm">
              <li>
                <Skeleton className="h-3.5 w-2.5 shrink-0 rounded-sm" />
                <ItemContent>
                  <TextPlaceholder slot="item-title" width={width} />
                </ItemContent>
                <ItemActions className="shrink-0">
                  <Skeleton className="size-6 shrink-0 rounded-2xl" />
                </ItemActions>
              </li>
            </Item>
          ))}
        </ItemGroup>
      </div>
    </LoadingPlaceholder>
  );
}

/** The targets heading and the first three groups of ComputerSettings. */
export function ComputerSectionPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <div className="settings-shortcut-group">
          <div className="flex items-center justify-between">
            <TextPlaceholder width="quarter" />
            <Skeleton className="h-7 w-28 shrink-0 rounded-2xl" />
          </div>
          <TextPlaceholder width="twoFifths" />
        </div>
        <div className="settings-shortcut-group">
          <TextPlaceholder width="third" />
          <Card size="sm" className="settings-card">
            <ItemsPlaceholder count={2} size="sm" media="icon" trailing="button" inCard />
          </Card>
        </div>
        <div className="settings-shortcut-group">
          <TextPlaceholder width="quarter" />
          <Card size="sm" className="settings-card">
            <ItemsPlaceholder count={2} size="sm" media="none" trailing="button" inCard />
          </Card>
        </div>
      </div>
    </LoadingPlaceholder>
  );
}

/**
 * Matches `DiagnosticsSettings`: heading, Run/Export/Connectivity action toolbar, and the layered
 * doctor checks skeleton so first paint transitions seamlessly into running checks.
 */
export function DiagnosticsSectionPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="gap-6">
      <SettingsHeadingPlaceholder />
      <div className="flex flex-wrap items-center gap-2">
        <Skeleton className="h-8 w-28 shrink-0 rounded-2xl" />
        <Skeleton className="h-8 w-32 shrink-0 rounded-2xl" />
        <div className="ms-auto flex shrink-0 items-center gap-2">
          <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
          <Skeleton className="h-3 w-28 shrink-0 rounded-full" />
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-5">
        <DoctorChecksShapes />
      </div>
    </LoadingPlaceholder>
  );
}

/**
 * Matches `AboutSettings`: `.about-page` directly inside `.settings-page` activates the
 * full-height flex column (`.settings-page:has(> .about-page)`), centering the app icon, title,
 * version and Check for Updates button over the bottom link strip.
 */
export function AboutSectionPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="about-page">
      <div className="about-hero">
        <div className="mb-2 flex size-28 items-center justify-center">
          <Skeleton className="size-24 rounded-3xl" />
        </div>
        <TextPlaceholder size="hero" width="full" className="w-14" />
        <span className="flex h-4.5 w-28 items-center justify-center">
          <Skeleton className="h-3 w-full rounded-full" />
        </span>
      </div>
      <div className="about-update">
        <Skeleton className="h-8 w-36 rounded-2xl" />
      </div>
      <div className="about-links">
        <Skeleton className="my-1.5 h-4 w-16 rounded-full" />
        <Skeleton className="my-1.5 h-4 w-16 rounded-full" />
        <Skeleton className="my-1.5 h-4 w-14 rounded-full" />
        <Skeleton className="my-1.5 h-4 w-20 rounded-full" />
      </div>
    </LoadingPlaceholder>
  );
}

import {
  useRef,
  type ComponentProps,
  type ReactNode,
  type Ref,
  type RefCallback,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { shortcutKeys } from '../../lib/shortcuts';
import { rendererPlatform } from '../../window-state';
import {
  Command,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@atd/ui/components/command';
import { HighlightedText } from '@atd/ui/components/highlighted-text';
import { Kbd, KbdGroup } from '@atd/ui/components/kbd';
import { Popover, PopoverContent } from '@atd/ui/components/popover';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { visibleGroups, type QuickOption, type QuickView } from './quick-options';
import { QuickPanelSections } from './quick-panel-sections';
import { useQuickPanel, type QuickPanelAria, type QuickPanelHandle } from './use-quick-panel';
import { sectionsOf, type SectionScroller } from './use-section-pin';
import './quick-panel.css';

/**
 * Where an editor places its panel; everything else about the surface is shared. `className`
 * carries the shared `quick-panel-content p-0` material plus any editor-specific cap.
 */
export type QuickPanelPlacement = Pick<
  ComponentProps<typeof PopoverContent>,
  | 'side'
  | 'sideOffset'
  | 'collisionBoundary'
  | 'avoidCollisions'
  | 'hideWhenDetached'
  | 'updatePositionStrategy'
  | 'className'
>;

/**
 * The list's value while no option is active. cmdk 1.1 selects its first enabled item on its own
 * (on mount while its value is empty, and whenever the selected item unmounts) and reports that
 * as a value change; it has no option to turn this off (pacocoursey/cmdk#171). A hidden first
 * item holding this value takes that selection, so it never highlights "Browse files…".
 */
const NO_OPTION = 'quick-panel:none';

export interface QuickPanelSurfaceProps {
  open: boolean;
  /** The rows to show; the owning editor builds them for its trigger. */
  view: QuickView;
  /** What Enter does to the active row, as the footer hint says. */
  enterHint: 'use' | 'insert';
  /** Closes the panel for the current trigger token (Esc, or a dismissal by Radix). */
  onDismiss: () => void;
  handleRef: Ref<QuickPanelHandle>;
  /** Combobox wiring for the editor content; null while closed. */
  onAriaChange: (aria: QuickPanelAria | null) => void;
  /** The `PopoverAnchor` (or anchored element) the panel positions against. */
  anchor: ReactNode;
  /** The editor's element: clicks in it move the caret, and the trigger under it decides. */
  owner: RefObject<Element | null>;
  placement: QuickPanelPlacement;
}

/**
 * The `@` / `/` panel surface shared by every editor with chips (plan 1.4). Focus never leaves
 * the editor: it forwards ↑ ↓ Enter Tab and ⌘↑ ⌘↓ through `handleRef`, the content refuses focus
 * (no auto-focus, mousedown cancelled), and Esc closes the panel in Radix's dismissable layer
 * before any outer Esc handler sees it. Groups with headings are sections: their headings pin
 * over the list's top edge, and with two or more a section bar there jumps between them.
 */
export function QuickPanelSurface({
  open,
  view,
  enterHint,
  onDismiss,
  handleRef,
  onAriaChange,
  anchor,
  owner,
  placement,
}: QuickPanelSurfaceProps) {
  const { t } = useTranslation('panel');
  const groups = visibleGroups(view.groups);
  const sections = sectionsOf(groups);
  // Only the trailing "Browse files…" group has no heading; it is an action, not a result.
  const empty = sections.length > 0 ? null : view.empty;
  const scroller = useRef<SectionScroller>(null);
  const { activeValue, activeSection, hover, jumpTo, list, pointerGate, setList, trackOption } =
    useQuickPanel({
      open,
      query: view.query,
      groups,
      sections,
      scroller,
      handleRef,
      onAriaChange,
    });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) onDismiss();
      }}
    >
      {anchor}
      <PopoverContent
        align="start"
        sideOffset={8}
        collisionPadding={8}
        {...placement}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          if (!event.isComposing) onDismiss();
        }}
        onInteractOutside={(event) => {
          // Clicks in the editor move the caret; the trigger under it decides whether to stay open.
          if (event.target instanceof Node && owner.current?.contains(event.target))
            event.preventDefault();
        }}
        onMouseDown={(event) => event.preventDefault()}
      >
        <Command
          shouldFilter={false}
          pointerGate={pointerGate}
          value={activeValue || NO_OPTION}
          onValueChange={hover}
          className="min-h-0 bg-transparent"
        >
          <QuickPanelSections
            ref={scroller}
            list={list}
            open={open}
            sections={sections}
            active={activeSection}
            onPick={jumpTo}
            onDismiss={onDismiss}
          >
            {view.body ? (
              <ScrollArea scrollShadow className="min-h-0 flex-1">
                {view.body}
              </ScrollArea>
            ) : (
              <CommandList
                ref={setList}
                label={t('quickPanel.listLabel')}
                scrollShadow
                className="max-h-none min-h-0 flex-1"
              >
                {activeValue === '' && <CommandItem value={NO_OPTION} hidden />}
                {empty !== null && (
                  <p className="px-2 py-6 text-center text-sm text-muted-foreground">{empty}</p>
                )}
                {groups.flatMap((group, index) => [
                  // The heading-less "Browse files…" group is set apart from whatever precedes it.
                  !group.heading && (index > 0 || empty !== null) && (
                    <CommandSeparator key={`${group.id}:rule`} alwaysRender />
                  ),
                  <CommandGroup
                    key={group.id}
                    value={group.id}
                    heading={
                      group.heading === undefined ? undefined : (
                        <HighlightedText text={group.heading} ranges={group.headingRanges} />
                      )
                    }
                  >
                    {group.notice && (
                      <p className="px-2 py-1.5 text-xs text-muted-foreground">{group.notice}</p>
                    )}
                    {group.options.map((option) => (
                      <QuickRow
                        key={option.value}
                        option={option}
                        track={trackOption(option.value)}
                      />
                    ))}
                  </CommandGroup>,
                ])}
              </CommandList>
            )}
          </QuickPanelSections>
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <KbdGroup>
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd>
              </KbdGroup>
              {t('quickPanel.hints.choose')}
            </span>
            {sections.length >= 2 && (
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <KbdGroup>
                  <Kbd>{shortcutKeys('CommandOrControl', rendererPlatform())[0]}</Kbd>
                  <Kbd>↓</Kbd>
                </KbdGroup>
                {t('quickPanel.hints.nextGroup')}
              </span>
            )}
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <Kbd>Enter</Kbd>
              {enterHint === 'use' ? t('quickPanel.hints.use') : t('quickPanel.hints.insert')}
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <Kbd>Esc</Kbd>
              {t('quickPanel.hints.close')}
            </span>
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Icon, title and one-line secondary text (query matches emphasized), trailing status. */
function QuickRow({
  option,
  track,
}: {
  option: QuickOption;
  /** Registers the option element so its id can become `aria-activedescendant`. */
  track: RefCallback<HTMLDivElement>;
}) {
  return (
    <CommandItem
      ref={track}
      value={option.value}
      disabled={option.disabled ?? false}
      data-checked={option.checked}
      onSelect={option.select}
    >
      {option.icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate" title={option.title}>
          <HighlightedText text={option.title} ranges={option.ranges?.title} />
        </span>
        {option.description && (
          <span className="truncate text-xs text-muted-foreground" title={option.description}>
            <HighlightedText text={option.description} ranges={option.ranges?.description} />
          </span>
        )}
      </span>
      {/* The item's trailing slot: it replaces the hidden check, so statuses sit flush right. */}
      {option.status && (
        <CommandShortcut
          className="max-w-2/5 shrink-0 truncate tracking-normal"
          title={option.status}
        >
          {option.status}
        </CommandShortcut>
      )}
    </CommandItem>
  );
}

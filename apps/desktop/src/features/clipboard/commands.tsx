import { useTranslation } from 'react-i18next';
import {
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { ChevronRight, Play } from 'lucide-react';
import { Button } from '@atd/ui/components/button';
import { PopoverContent } from '@atd/ui/components/popover';
import { Separator } from '@atd/ui/components/separator';
import { createPointerGate } from '@atd/ui/lib/pointer-gate';
import { cn } from '@atd/ui/lib/utils';
import { ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';
import { CommandIcon } from '../commands/command-icon';
import {
  ConfigBackHeader,
  ConfigOption,
  ConfigOptionList,
} from '../providers/model-config-subviews';
import {
  focusElement,
  focusRootEdge,
  handlePopoverPointerLeave,
  handlePopoverPointerMove,
  handleRootKeyDown,
  handleSubviewKeyDown,
  isPopoverNavKey,
  type RootFocusEdge,
} from '../providers/model-config-keys';
import { Commands, destinations, offered, type Request, type Destination } from './use-command';
import type { Clip } from './records';
import type { CommandDefinition } from '../../client/agent/command-schema';
import { commandValues } from '../../client/agent/command-arguments';
type Page = { command: CommandDefinition; field?: string } | null;

function onDrill(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowRight' || event.shiftKey || !isPopoverNavKey(event)) return;
  event.preventDefault();
  event.currentTarget.click();
}

function ParameterRow({
  field,
  label,
  value,
  open,
}: {
  field: string;
  label: string;
  value: string;
  open: () => void;
}) {
  return (
    <button
      type="button"
      data-root-item={field}
      className="model-config-row model-config-row-nav menu-hit-area"
      onClick={open}
      onKeyDown={onDrill}
    >
      <span className="model-config-row-label">{label}</span>
      <span className="model-config-row-value">{value}</span>
      <ChevronRight className="size-4 shrink-0" />
    </button>
  );
}

function CommandSettings({
  request,
  context,
  field,
  drill,
  setDestination,
  pick,
  back,
  run,
}: {
  request: Request;
  context: boolean;
  field: string | undefined;
  drill: (field: string) => void;
  pick: (key: string, value: string) => void;
  setDestination: (next: Destination) => void;
  back: () => void;
  run: () => void;
}) {
  const { t } = useTranslation('clipboard');
  const { command, values, destination } = request;
  const params = command.parameters.filter((p) => p.type === 'enum');
  const param = params.find((p) => p.key === field);
  const output = t('destination');
  const runButton = (
    <Button type="button" data-root-item variant="secondary" onClick={context ? undefined : run}>
      <Play />
      {t('run', { name: command.name })}
    </Button>
  );

  return (
    <div className="model-config-subview command-settings">
      <ConfigBackHeader title={field ? (param?.label ?? output) : command.name} onBack={back} />
      {field ? (
        <ConfigOptionList listRef={null}>
          {param
            ? param.options.map(({ label, value }) => (
                <ConfigOption
                  key={value}
                  checked={values[param.key] === value}
                  onSelect={() => {
                    pick(param.key, value);
                    back();
                  }}
                >
                  {label}
                </ConfigOption>
              ))
            : destinations.map((value) => (
                <ConfigOption
                  key={value}
                  checked={destination === value}
                  onSelect={() => {
                    setDestination(value);
                    back();
                  }}
                >
                  {t(`destinations.${value}`)}
                </ConfigOption>
              ))}
        </ConfigOptionList>
      ) : (
        <div className="model-config-root">
          {params.map((p) => (
            <ParameterRow
              key={p.key}
              field={p.key}
              label={p.label}
              value={p.options.find((o) => o.value === values[p.key])?.label ?? t('choose')}
              open={() => drill(p.key)}
            />
          ))}
          <ParameterRow
            field="$destination"
            label={output}
            value={t(`destinations.${destination}`)}
            open={() => drill('$destination')}
          />
          <Separator />
          {context ? (
            <ItemMenuItem asChild onSelect={run}>
              {runButton}
            </ItemMenuItem>
          ) : (
            runButton
          )}
        </div>
      )}
    </div>
  );
}

type Props = {
  item: Clip;
  start: (req: Request) => void;
} & (
  | { context: true; children: ReactNode }
  | {
      context?: false;
      initialFocus: RootFocusEdge | null;
      onCloseAutoFocus: (event: Event) => void;
    }
);

export function CommandMenu(props: Props) {
  const { item, start, context } = props;
  const { t } = useTranslation('clipboard');
  const { commands, picked, setPicked } = use(Commands)!;
  const [view, setView] = useState<Page>(null);
  const [outputs, setOutputs] = useState<Record<string, Destination>>({});
  const [pointer] = useState(() => createPointerGate(!context && !!props.initialFocus));
  const root = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const switched = !!view || !!focus;
  const rows = offered(item, commands);
  const key = view?.field ?? view?.command.name ?? 'commands';

  function show(next: Page, returnTo: string | null = null) {
    pointer.lock();
    setFocus(returnTo);
    setView(next);
  }
  function back() {
    if (!view) return;
    if (view.field) show({ command: view.command }, view.field);
    else show(null, view.command.id);
  }
  const initialFocus = context ? null : props.initialFocus;
  const focusPage = useCallback(
    (host: HTMLElement) => {
      if (focus)
        return focusElement(
          Array.from(host.querySelectorAll<HTMLElement>('[data-root-item]')).find(
            (el) => el.dataset.rootItem === focus,
          ) ?? null,
        );
      if (view?.field) return focusElement(host.querySelector<HTMLElement>('[data-checked=true]'));
      const edge = view ? 'first' : initialFocus;
      focusElement(edge ? focusRootEdge(host, edge) : null, host);
    },
    [focus, view, initialFocus],
  );
  useLayoutEffect(() => {
    if (context && switched && root.current) focusPage(root.current);
  }, [context, focusPage, switched]);

  const command = view?.command;
  const request = command && {
    item,
    command,
    values: commandValues(command, picked[command.id]),
    destination: outputs[command.id] ?? destinations[0],
  };
  const content =
    view && request ? (
      <CommandSettings
        request={request}
        context={!!context}
        field={view.field}
        drill={(field) => show({ command: view.command, field })}
        pick={(key, value) =>
          setPicked({ ...picked, [request.command.id]: { ...request.values, [key]: value } })
        }
        setDestination={(value) =>
          setOutputs((state) => ({ ...state, [request.command.id]: value }))
        }
        back={back}
        run={() => start(request)}
      />
    ) : (
      <div className="model-config-root command-list">
        {rows.map((command) => {
          const { name, id } = command;
          const label = (
            <>
              <CommandIcon templateId={id} className="size-4 shrink-0" />
              <span className="model-config-row-label">{name}</span>
              <ChevronRight className="ml-auto size-4 shrink-0" />
            </>
          );
          return context ? (
            <ItemMenuItem
              key={id}
              className="command-entry"
              data-root-item={id}
              textValue={name}
              onKeyDown={onDrill}
              onSelect={(event) => {
                event.preventDefault();
                show({ command });
              }}
            >
              {label}
            </ItemMenuItem>
          ) : (
            <button
              key={id}
              type="button"
              className="command-entry model-config-row model-config-row-nav menu-hit-area"
              data-root-item={id}
              onKeyDown={onDrill}
              onClick={() => show({ command })}
            >
              {label}
            </button>
          );
        })}
        {context && rows.length > 0 && <ItemMenuSeparator />}
        {context && props.children}
      </div>
    );

  const navigation = {
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) =>
      handlePopoverPointerMove(event, pointer),
    onPointerLeave: (event: React.PointerEvent<HTMLDivElement>) =>
      handlePopoverPointerLeave(event, pointer),
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      if (isPopoverNavKey(event)) pointer.lock();
      const host = event.currentTarget;
      if (view?.field || event.key === 'ArrowLeft' || event.key === 'Backspace') {
        handleSubviewKeyDown(event, {
          onBack: back,
          optionList: host.querySelector('.model-config-effort-list'),
        });
      } else {
        handleRootKeyDown(event, host, () => {});
      }
    },
  };
  const title = view?.field
    ? (view.command.parameters.find((p) => p.key === view.field)?.label ?? t('destination'))
    : (view?.command.name ?? t('commands'));
  if (context) {
    return (
      <div
        key={key}
        ref={root}
        className="command-context text-sm"
        tabIndex={-1}
        aria-label={title}
        {...(view && navigation)}
      >
        {content}
      </div>
    );
  }

  return (
    <PopoverContent
      key={key}
      aria-label={title}
      className={cn('model-picker model-picker-scoped p-0', switched && 'data-open:animate-none!')}
      side="top"
      align="start"
      sideOffset={8}
      collisionPadding={8}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        if (event.currentTarget instanceof HTMLElement) focusPage(event.currentTarget);
      }}
      onCloseAutoFocus={props.onCloseAutoFocus}
      {...navigation}
    >
      {content}
    </PopoverContent>
  );
}

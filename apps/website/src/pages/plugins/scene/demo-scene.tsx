import type { ReactNode } from 'react';
import type { PluginDemo, PluginDemoStep } from '../../../content/plugins-market-schema';
import { useCopy } from '../../../i18n/lang';
import { AtdPanel, Composer } from './atd-panel';
import { MacScreen, NotificationView, Phone, StatusItem } from './mac';
import { LaunchPill, ViewHeader, ViewSearch, ViewSection } from './plugin-view';
import { sceneCopy } from './scene-copy';
import { TranscriptStep } from './transcript';
import { useFollowLatest } from './use-follow-latest';
import './scene.css';

/** When the first step enters, and the pause before each next one, in ms. */
const FIRST_STEP = 250;
const STEP_GAP = 650;

type Variant = 'full' | 'compact';

interface Placed {
  step: PluginDemoStep;
  /** Its place in the plugin's sequence, which sets when it enters. */
  index: number;
}

/** What every surface receives: its steps, the variant, and the plugin's name where Atd shows it. */
interface SurfaceProps {
  steps: Placed[];
  variant: Variant;
  plugin: string;
}

const kindOf = (step: PluginDemoStep) => Object.keys(step)[0];
const isList = (placed: Placed) => 'list' in placed.step;
const isPhoneNote = (step: PluginDemoStep) =>
  'notification' in step && step.notification.device === 'phone';

/**
 * One step in its place: revealed in sequence in a full scene, static in a compact one. `label`
 * is said before it; `className` gives the step's own box, such as the glass of a banner, which
 * must be the revealed element itself because a fading ancestor would drop its blur.
 */
function Step({
  placed,
  variant,
  label,
  className,
  children,
}: {
  placed: Placed;
  variant: Variant;
  label?: string | undefined;
  className?: string | undefined;
  children: ReactNode;
}) {
  const reveal =
    variant === 'full'
      ? { 'data-reveal': 'rise', 'data-reveal-delay': String(FIRST_STEP + placed.index * STEP_GAP) }
      : {};
  return (
    <li
      className={className ? `scene__step ${className}` : 'scene__step'}
      data-step={kindOf(placed.step)}
      {...reveal}
    >
      {label ? <span className="sr-only">{label}: </span> : null}
      {children}
    </li>
  );
}

/** A step that is not the surface's own kind, shown where it would appear in a conversation. */
function OtherStep({ step, plugin }: { step: PluginDemoStep; plugin: string }) {
  if ('list' in step) {
    return (
      <div className="atd-view" data-inline="">
        <ViewSection list={step.list} plugin={plugin} selected={false} />
      </div>
    );
  }
  if ('notification' in step) return <NotificationView note={step.notification} />;
  if ('status' in step) return <StatusItem status={step.status} pressed={false} />;
  return <TranscriptStep step={step} plugin={plugin} />;
}

/** The box a step takes in a conversation: approvals and notifications bring their own glass. */
const transcriptBox = (step: PluginDemoStep) =>
  'ask' in step ? 'atd-approval' : 'notification' in step ? 'note' : undefined;

/** A conversation in the task panel, resting on the composer; its title is the first request. */
function PanelSurface({ steps, variant, plugin }: SurfaceProps) {
  const t = useCopy(sceneCopy);
  const transcript = useFollowLatest<HTMLOListElement>(variant === 'full');
  const first = steps.find(({ step }) => 'user' in step)?.step;
  return (
    <MacScreen>
      <AtdPanel
        view="task"
        title={first && 'user' in first ? first.user : t.newTask}
        footer={<Composer placeholder={t.followUp} />}
      >
        <ol className="atd-transcript" ref={transcript}>
          {steps.map((placed) => (
            <Step
              key={placed.index}
              placed={placed}
              variant={variant}
              className={transcriptBox(placed.step)}
            >
              <OtherStep step={placed.step} plugin={plugin} />
            </Step>
          ))}
        </ol>
      </AtdPanel>
    </MacScreen>
  );
}

/**
 * The panel's home screen: the plugin's home view in the welcome's place, with its search field
 * over one section per list, and its commands in the launch row, the first with its tooltip open.
 */
function HomeSurface({ steps, variant, plugin }: SurfaceProps) {
  const t = useCopy(sceneCopy);
  const top = steps.filter(({ step }) => !('command' in step));
  const launch = steps.filter(({ step }) => 'command' in step);
  const firstList = top.find(isList);
  return (
    <MacScreen>
      <AtdPanel view="home" title={t.newTask} footer={<Composer placeholder={t.composer} />}>
        <div className="atd-home">
          {top.length === 0 ? (
            <div className="atd-home__welcome" aria-hidden="true">
              <p className="atd-home__title">{t.welcome}</p>
              <p className="atd-home__subtitle">{t.welcomeHint}</p>
            </div>
          ) : (
            <div className="atd-view" data-home="">
              <ViewSearch />
              <ol className="atd-view__sections">
                {top.map((placed) => (
                  <Step key={placed.index} placed={placed} variant={variant}>
                    {'list' in placed.step ? (
                      <ViewSection
                        list={placed.step.list}
                        plugin={plugin}
                        selected={placed === firstList}
                      />
                    ) : (
                      <OtherStep step={placed.step} plugin={plugin} />
                    )}
                  </Step>
                ))}
              </ol>
            </div>
          )}
          {launch.length > 0 ? (
            <ol className="atd-home__launch" aria-label={t.commandsLabel}>
              {launch.map((placed, index) =>
                'command' in placed.step ? (
                  <Step key={placed.index} placed={placed} variant={variant}>
                    <LaunchPill command={placed.step.command} plugin={plugin} open={index === 0} />
                  </Step>
                ) : null,
              )}
            </ol>
          ) : null}
        </div>
      </AtdPanel>
    </MacScreen>
  );
}

/**
 * The Mac: its menu bar holds the plugin's status item; banners stack under the bar's right end,
 * newest on top; a list shows in Atd's panel, which a click on the status item opens (a status item
 * runs a command, never a native menu), so the item shows pressed. Notifications sent to a phone
 * show on its Lock Screen beside the Mac.
 */
function DesktopSurface({ steps, variant, plugin }: SurfaceProps) {
  const t = useCopy(sceneCopy);
  const status = steps.filter(({ step }) => 'status' in step);
  const phone = steps.filter(({ step }) => isPhoneNote(step));
  const banners = steps.filter(({ step }) => 'notification' in step && !isPhoneNote(step));
  const inPanel = steps.filter(
    (placed) => !('status' in placed.step) && !('notification' in placed.step),
  );
  const lists = inPanel.filter(isList);
  const firstList = lists[0];
  return (
    <>
      <MacScreen
        status={
          status.length > 0 ? (
            <ol className="mac-menubar__status">
              {status.map((placed) =>
                'status' in placed.step ? (
                  <Step key={placed.index} placed={placed} variant={variant}>
                    <StatusItem status={placed.step.status} pressed={lists.length > 0} />
                  </Step>
                ) : null,
              )}
            </ol>
          ) : null
        }
      >
        {banners.length > 0 ? (
          <ol className="mac__banners">
            {banners.map((placed) =>
              'notification' in placed.step ? (
                <Step key={placed.index} placed={placed} variant={variant} className="note">
                  <NotificationView note={placed.step.notification} />
                </Step>
              ) : null,
            )}
          </ol>
        ) : null}
        {inPanel.length > 0 ? (
          <AtdPanel view="home" title={t.newTask} className="atd-panel--layer">
            {firstList && 'list' in firstList.step ? (
              <ViewHeader plugin={plugin} title={firstList.step.list.title} />
            ) : null}
            <div className="atd-view">
              {lists.length > 0 ? <ViewSearch /> : null}
              <ol className="atd-view__sections">
                {inPanel.map((placed) => (
                  <Step
                    key={placed.index}
                    placed={placed}
                    variant={variant}
                    label={placed === firstList ? t.inPanel : undefined}
                  >
                    {'list' in placed.step ? (
                      <ViewSection
                        list={placed.step.list}
                        plugin={plugin}
                        selected={placed === firstList}
                      />
                    ) : (
                      <OtherStep step={placed.step} plugin={plugin} />
                    )}
                  </Step>
                ))}
              </ol>
            </div>
          </AtdPanel>
        ) : null}
      </MacScreen>
      {phone.length > 0 ? (
        <Phone>
          <ol className="phone__notes">
            {phone.map((placed) =>
              'notification' in placed.step ? (
                <Step key={placed.index} placed={placed} variant={variant} className="note">
                  <NotificationView note={placed.step.notification} />
                </Step>
              ) : null,
            )}
          </ol>
        </Phone>
      ) : null}
    </>
  );
}

/** The scene's devices, one reveal group whose steps enter in the plugin's order. */
function Surface({
  demo,
  variant,
  plugin,
}: {
  demo: PluginDemo;
  variant: Variant;
  plugin: string;
}) {
  const steps = demo.steps.map((step, index) => ({ step, index }));
  const props = { steps, variant, plugin };
  const View = { panel: PanelSurface, home: HomeSurface, desktop: DesktopSurface }[demo.surface];
  return (
    <div className="scene__devices" data-reveal-group={variant === 'full' ? '' : undefined}>
      <View {...props} />
    </div>
  );
}

/**
 * A plugin's demo: Atd as it runs on a Mac, driven by the plugin's `demo` steps. The full scene is
 * a figure whose steps enter one after another as it comes into view (all at once under reduced
 * motion), with the caption below; the compact one previews it on a card, still and hidden from
 * screen readers. `plugin` is the plugin's localized title, which Atd shows on its effects,
 * approvals, views and commands.
 */
export function DemoScene({
  demo,
  variant,
  plugin,
}: {
  demo: PluginDemo;
  variant: Variant;
  plugin: string;
}) {
  const t = useCopy(sceneCopy);
  const surface = <Surface demo={demo} variant={variant} plugin={plugin} />;
  if (variant === 'compact') {
    return (
      <div className="scene" data-variant="compact" data-surface={demo.surface} aria-hidden="true">
        {surface}
      </div>
    );
  }
  return (
    <figure className="scene" data-variant="full" data-surface={demo.surface}>
      <div className="scene__stage display">{surface}</div>
      <figcaption className="scene__caption">
        <span className="sr-only">{t.demo}: </span>
        {demo.caption}
      </figcaption>
    </figure>
  );
}

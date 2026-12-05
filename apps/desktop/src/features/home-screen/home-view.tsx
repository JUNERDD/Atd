import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import type { HomeEmptySetting } from '@atd/agent-contracts';
import type { AgentSnapshot } from '../../client/agent/bridge';
import type { CommandDefinition } from '../../client/agent/command-schema';
import type { AgentTask } from '../../client/agent/task-schema';
import { ActiveSessions } from './active-sessions';
import { HomePlugin } from './home-plugin';
import { LaunchRow } from './launch-row';
import { useHomeEmptyChoice } from './use-home-empty';
import { homeKeyDown } from './use-home-keys';
import './home.css';

/**
 * The new task's home, inside the welcome page (`WelcomePresence`) so that it dissolves with it on
 * the first send: the welcome and the tasks in progress at the top, which yield height, and the
 * launch row of commands right above the composer, which keeps its place at the bottom. A plugin's
 * view or surface the user chose (`homeEmpty`) takes the welcome's place while it is available;
 * the built-in welcome shows otherwise, and until the service lists what is available.
 * Keys move through it as `homeKeyDown` describes.
 */
export function HomeView({
  ref,
  commands,
  tasks,
  activity,
  homeEmpty,
  onOpenTask,
  onChooseCommand,
}: {
  ref: Ref<HTMLDivElement>;
  commands: CommandDefinition[];
  tasks: AgentTask[];
  activity: AgentSnapshot['activity'];
  /** The user's choice for the welcome's place (`UserSettings.homeEmpty`). */
  homeEmpty: HomeEmptySetting;
  onOpenTask: (taskId: string) => void;
  onChooseCommand: (id: string) => void;
}) {
  const { t } = useTranslation('panel');
  const choice = useHomeEmptyChoice(homeEmpty);
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- delegates arrow-key and Esc navigation across the focusable cards and launch row items inside.
    <div ref={ref} className="home" onKeyDown={homeKeyDown}>
      <div className="home-top">
        {choice ? (
          <HomePlugin candidate={choice} onOpenTask={onOpenTask} />
        ) : (
          <div className="home-welcome">
            <h2 className="home-title" title={t('welcome.title')}>
              {t('welcome.title')}
            </h2>
            <p className="home-subtitle" title={t('welcome.subtitle')}>
              {t('welcome.subtitle')}
            </p>
            {!window.desktop && (
              <p className="text-xs text-muted-foreground">{t('welcome.desktopOnly')}</p>
            )}
          </div>
        )}
        <ActiveSessions tasks={tasks} activity={activity} onOpen={onOpenTask} />
      </div>
      <div className="home-launch">
        <LaunchRow commands={commands} onChoose={onChooseCommand} />
      </div>
    </div>
  );
}

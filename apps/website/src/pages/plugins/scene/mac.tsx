import type { ReactNode } from 'react';
import {
  BatteryFull,
  Bell,
  Camera,
  CircleUserRound,
  Flashlight,
  Search,
  Signal,
  ToggleRight,
  Wifi,
} from 'lucide-react';
import type { PluginDemoStep } from '../../../content/plugins-market-schema';
import { mediaUrl } from '../../../content/media';
import { useCopy } from '../../../i18n/lang';
import { AtdMark } from './atd-panel';
import { sceneCopy } from './scene-copy';
import './mac.css';

/**
 * The devices a scene happens on, in macOS 26 and iOS 26 dark appearance: the Mac's screen (its
 * desktop, the menu bar with Atd and a plugin's status item, and notification banners) and an
 * iPhone's Lock Screen. The desktop is the published backdrop the home page's cases use, cropped
 * below the menu bar and above the Dock baked into it, so the bar drawn here is the only one.
 */

type Notification = Extract<PluginDemoStep, { notification: unknown }>['notification'];

/** The desktop picture, cropped to its open sky between the baked menu bar and the Dock. */
export function Wallpaper({ className }: { className: string }) {
  return (
    <span className={className} aria-hidden="true">
      <img src={mediaUrl('/cases/layers/desktop.webp')} alt="" loading="lazy" decoding="async" />
    </span>
  );
}

/**
 * The menu bar's right end: the plugin's status items (`status`), Atd's mark, the system's items
 * and the clock. A pressed status item is the one whose click opened the panel below it.
 */
function MenuBar({ status }: { status: ReactNode }) {
  const t = useCopy(sceneCopy);
  return (
    <div className="mac-menubar">
      {status}
      <span className="mac-menubar__system" aria-hidden="true">
        <span className="mac-menubar__item">
          <AtdMark className="mac-menubar__mark" />
        </span>
        <span className="mac-menubar__item">
          <Wifi />
        </span>
        <span className="mac-menubar__item">
          <Search />
        </span>
        <span className="mac-menubar__item">
          <CircleUserRound />
        </span>
        <span className="mac-menubar__item">
          <ToggleRight />
        </span>
        <span className="mac-menubar__clock">{t.clock}</span>
      </span>
    </div>
  );
}

/** A plugin's menu bar item: its title (a symbol it names is not part of the demo). */
export function StatusItem({
  status,
  pressed,
}: {
  status: Extract<PluginDemoStep, { status: unknown }>['status'];
  pressed: boolean;
}) {
  const t = useCopy(sceneCopy);
  return (
    <span className="mac-status" data-pressed={pressed ? '' : undefined}>
      <span className="sr-only">
        {t.menuBar}: {status.label}.{' '}
      </span>
      <span className="mac-status__text">{status.text}</span>
    </span>
  );
}

/**
 * The Mac's screen: the desktop, and over it the scaled canvas with the menu bar and what the
 * scene lays out below the bar. Beside a phone, the screen grows to the phone's height.
 */
export function MacScreen({ status, children }: { status?: ReactNode; children: ReactNode }) {
  const t = useCopy(sceneCopy);
  return (
    <div className="mac">
      <Wallpaper className="mac__wallpaper" />
      <div className="mac__canvas scene-zoom">
        <p className="sr-only">{t.mac}</p>
        <MenuBar status={status} />
        <div className="mac__desktop">{children}</div>
      </div>
    </div>
  );
}

/**
 * A notification as the device shows it: on the Mac a banner from Atd under the menu bar's right
 * end, on the phone a Lock Screen notification from the push app the plugin sends through.
 */
export function NotificationView({ note }: { note: Notification }) {
  const t = useCopy(sceneCopy);
  const phone = note.device === 'phone';
  return (
    <>
      <span className="sr-only">{phone ? t.phoneNotification : t.macNotification}: </span>
      {phone ? (
        <span className="note__icon" data-app="push" aria-hidden="true">
          <Bell />
        </span>
      ) : (
        <img className="note__icon" src="/icon-192.png" alt="" aria-hidden="true" />
      )}
      <span className="note__body">
        <span className="note__title">{note.title}</span>
        <span className="note__text">{note.body}</span>
      </span>
      <span className="note__time" aria-hidden="true">
        {t.now}
      </span>
    </>
  );
}

/** An iPhone's Lock Screen: the date and time over the wallpaper, notifications at the bottom. */
export function Phone({ children }: { children: ReactNode }) {
  const t = useCopy(sceneCopy);
  return (
    <div className="phone">
      <div className="phone__device">
        <div className="phone__screen">
          <Wallpaper className="phone__wallpaper" />
          <p className="sr-only">{t.phone}</p>
          <span className="phone__island" aria-hidden="true" />
          <span className="phone__status" aria-hidden="true">
            <Signal />
            <Wifi />
            <BatteryFull />
          </span>
          <span className="phone__clock" aria-hidden="true">
            <span className="phone__date">{t.phoneDate}</span>
            <span className="phone__time">9:41</span>
          </span>
          {children}
          <span className="phone__controls" aria-hidden="true">
            <span className="phone__control">
              <Flashlight />
            </span>
            <span className="phone__control">
              <Camera />
            </span>
          </span>
          <span className="phone__home" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}

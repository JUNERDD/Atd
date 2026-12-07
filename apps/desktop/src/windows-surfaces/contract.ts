export type EdgeSide = 'left' | 'right';
export type MiniMode = 'tucked' | 'expanded' | 'commands';
export type MiniIconName =
  | 'atd'
  | 'new-task'
  | 'screenshot'
  | 'commands'
  | 'activity'
  | 'collapse'
  | 'label';

export interface OverlayButton {
  readonly label: string;
  readonly dismiss?: boolean | undefined;
  readonly primary?: boolean | undefined;
}

export interface OverlayInput {
  readonly submitIndex: number;
  readonly placeholder: string;
}

export interface ActivityRow {
  readonly title: string;
  readonly status: string;
  readonly detail: string;
  readonly index: number;
}

export interface ActivityGroup {
  readonly title: string;
  readonly rows: readonly ActivityRow[];
}

export interface ReviewChange {
  readonly kind: 'same' | 'insert' | 'delete';
  readonly text: string;
}

export interface ReviewContent {
  readonly source?: string | null | undefined;
  readonly changes?: readonly ReviewChange[] | undefined;
  readonly note?: string | null | undefined;
}

export interface MediaContent {
  readonly kind: 'image' | 'video';
  readonly zoomPercent: number;
}

export interface OverlayLabels {
  readonly moreActions: string;
  readonly moveMiniPanel: string;
  readonly original: string;
}

export interface AppearanceUpdate {
  readonly dark: boolean;
  readonly opaque: boolean;
  readonly edgeSide?: EdgeSide | null | undefined;
}

export interface PreferencesUpdate {
  readonly glow: boolean;
  readonly formatAnswer: boolean;
}

export interface CardMessage {
  readonly kind: 'card';
  readonly identity: string;
  readonly generation: number;
  readonly language: string;
  readonly title: string;
  readonly body: string;
  readonly buttons: readonly OverlayButton[];
  readonly compact?: boolean | undefined;
  readonly working?: boolean | undefined;
  dark?: boolean | undefined;
  opaque?: boolean | undefined;
  glow?: boolean | undefined;
  formatAnswer?: boolean | undefined;
  readonly markdown?: boolean | undefined;
  readonly append?: boolean | undefined;
  readonly edge?: boolean | undefined;
  edgeSide?: EdgeSide | undefined;
  readonly miniMode?: MiniMode | undefined;
  readonly miniIcons?: readonly MiniIconName[] | undefined;
  readonly input?: OverlayInput | null | undefined;
  readonly draftActions?: readonly number[] | undefined;
  readonly review?: ReviewContent | null | undefined;
  readonly media?: MediaContent | null | undefined;
  readonly groups?: readonly ActivityGroup[] | undefined;
  readonly labels?: Partial<OverlayLabels> | undefined;
}

export interface ChunkMessage {
  readonly kind: 'chunk';
  readonly generation: number;
  readonly chunk: string;
  readonly end: boolean;
}

export interface AppearanceMessage {
  readonly kind: 'appearance';
  readonly generation: number;
  readonly appearance: AppearanceUpdate;
}

export interface PreferencesMessage {
  readonly kind: 'preferences';
  readonly generation: number;
  readonly preferences: PreferencesUpdate;
}

export type OverlayMessage = CardMessage | ChunkMessage | AppearanceMessage | PreferencesMessage;

export type OverlayOutboundMessage =
  | { readonly ready: true }
  | { readonly painted: number }
  | { readonly mediaFailed: number }
  | { readonly kind: 'edgeDrag'; readonly generation: number }
  | { readonly generation: number; readonly focus: boolean }
  | { readonly generation: number; readonly index: number; readonly text?: string | undefined };

export interface OverlayBridge extends EventTarget {
  postMessage(message: OverlayOutboundMessage): void;
}

export const DEFAULT_LABELS: OverlayLabels = {
  moreActions: 'More actions',
  moveMiniPanel: 'Move mini panel',
  original: 'Original',
};

export function resolveLabels(labels?: Partial<OverlayLabels>): OverlayLabels {
  return {
    moreActions: labels?.moreActions || DEFAULT_LABELS.moreActions,
    moveMiniPanel: labels?.moveMiniPanel || DEFAULT_LABELS.moveMiniPanel,
    original: labels?.original || DEFAULT_LABELS.original,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isOverlayBridge(value: unknown): value is OverlayBridge {
  return (
    isRecord(value) &&
    typeof value.postMessage === 'function' &&
    typeof value.addEventListener === 'function'
  );
}

export function getOverlayBridge(): OverlayBridge | null {
  const chrome: unknown = Reflect.get(window, 'chrome');
  if (!isRecord(chrome)) return null;
  return isOverlayBridge(chrome.webview) ? chrome.webview : null;
}

export function isEdgeSide(value: unknown): value is EdgeSide {
  return value === 'left' || value === 'right';
}

export function isOverlayMessage(data: unknown): data is OverlayMessage {
  if (!isRecord(data) || typeof data.generation !== 'number') return false;
  switch (data.kind) {
    case 'card':
      return (
        typeof data.identity === 'string' &&
        typeof data.language === 'string' &&
        typeof data.title === 'string' &&
        typeof data.body === 'string' &&
        Array.isArray(data.buttons)
      );
    case 'chunk':
      return typeof data.chunk === 'string' && typeof data.end === 'boolean';
    case 'appearance':
      return (
        isRecord(data.appearance) &&
        typeof data.appearance.dark === 'boolean' &&
        typeof data.appearance.opaque === 'boolean'
      );
    case 'preferences':
      return (
        isRecord(data.preferences) &&
        typeof data.preferences.glow === 'boolean' &&
        typeof data.preferences.formatAnswer === 'boolean'
      );
    default:
      return false;
  }
}

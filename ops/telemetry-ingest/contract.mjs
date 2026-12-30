// @ts-check

export const MAX_BATCH_EVENTS = 50;
export const MAX_BATCH_BYTES = 32_768;
export const MAX_CRASH_FRAMES = 32;
export const MAX_FRAME_INDEX = 63;
export const MAX_IMAGE_OFFSET = 2_147_483_647;

export const VERSION_RE = /^[0-9A-Za-z._+-]{1,32}$/;
export const CODE_TOKEN_RE = /^[0-9A-Za-z._:-]{1,48}$/;
export const DAILY_TOKEN_RE = /^[0-9a-f]{32}$/;
export const REPORT_ID_RE = /^[0-9a-f]{16,64}$/;
export const IMAGE_UUID_RE = /^[0-9A-Fa-f-]{32,36}$/;
export const EVENT_ID_RE = /^[0-9A-Za-z_-]{16,64}$/;
export const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

export const ARCHES = new Set(['arm64', 'x64']);
export const LANGUAGES = new Set(['en', 'zh-CN']);
export const DURATION_BUCKETS = new Set([
  'under_1s',
  '1s_to_5s',
  '5s_to_30s',
  '30s_to_2m',
  'over_2m',
]);
export const TASK_STATUSES = new Set(['completed', 'failed', 'cancelled']);
export const TRIGGER_KINDS = new Set([
  'manual',
  'command',
  'shortcut',
  'selection',
  'automation',
  'capture',
  'plugin',
]);
export const ERROR_CATEGORIES = new Set([
  'none',
  'network',
  'auth',
  'rate_limit',
  'provider',
  'validation',
  'permission',
  'timeout',
  'crash',
  'render',
  'internal',
]);
export const NON_EMPTY_ERROR_CATEGORIES = new Set([
  'network',
  'auth',
  'rate_limit',
  'provider',
  'validation',
  'permission',
  'timeout',
  'crash',
  'render',
  'internal',
]);
export const PLUGIN_SOURCES = new Set(['catalog', 'custom']);
export const PANEL_ENTRIES = new Set([
  'shortcut',
  'status_item',
  'mini_panel',
  'onboarding',
  'command',
  'other',
]);
export const SURFACES = new Set(['renderer', 'service', 'shell']);
export const CRASH_PROCESSES = new Set(['Atd', 'atd-computer-driver']);
export const ALLOWED_IMAGES = new Set([
  'Atd',
  'atd-computer-driver',
  'AICore',
  'AIRelay',
  'AIShell',
  'AIComputerDriver',
  'AIWidgetModel',
  'AIWidgetRender',
]);

export const SENSITIVE_LOWER_SUBSTRINGS = [
  '/users/',
  '/home/',
  'c:\\',
  '\\users\\',
  'file://',
  'http://',
  'https://',
  'bearer ',
];
export const SENSITIVE_EXACT_SUBSTRINGS = ['@'];
export const SENSITIVE_PATTERNS = [
  /(?:^|[^0-9A-Za-z])sk-(?:(?:proj|live|test|ant|svcacct|admin)-)?[A-Za-z0-9_-]{12,}/,
  /(?:^|[^0-9A-Za-z])sk_(?:live|test)_[A-Za-z0-9]{12,}/,
  /(?:^|[^0-9A-Za-z])gh[pousr]_[A-Za-z0-9]{12,}/,
  /(?:^|[^0-9A-Za-z])AIza[0-9A-Za-z_-]{12,}/,
];

export const BATCH_KEYS = new Set(['schemaVersion', 'sentAt', 'events']);
export const BASE_RECORD_KEYS = new Set([
  'schemaVersion',
  'id',
  'timestamp',
  'appVersion',
  'buildVersion',
  'osVersion',
  'arch',
  'language',
  'kind',
  'event',
  'properties',
]);
export const USAGE_RECORD_KEYS = new Set([...BASE_RECORD_KEYS, 'dailyToken']);
export const CRASH_FRAME_KEYS = new Set(['frameIndex', 'imageName', 'imageUuid', 'imageOffset']);
export const IPS_SUMMARY_KEYS = new Set([
  'reportId',
  'processName',
  'exceptionType',
  'signal',
  'terminationNamespace',
  'terminationCode',
  'frames',
]);
export const PANEL_OPENED_KEYS = new Set(['entry']);
export const TASK_FINISHED_KEYS = new Set([
  'triggerKind',
  'status',
  'errorCategory',
  'durationBucket',
]);
export const PLUGIN_INSTALLED_KEYS = new Set(['source']);
export const ERROR_CAPTURED_KEYS = new Set(['surface', 'errorCategory']);

/**
 * @typedef {{
 *   frameIndex: number,
 *   imageName: string,
 *   imageUuid: string,
 *   imageOffset: number,
 * }} TelemetryCrashFrame
 */
/**
 * @typedef {{
 *   schemaVersion: 1,
 *   id: string,
 *   timestamp: string,
 *   appVersion: string,
 *   buildVersion: string,
 *   osVersion: string,
 *   arch: 'arm64' | 'x64',
 *   language: 'en' | 'zh-CN',
 *   dailyToken?: string,
 *   kind: 'usage' | 'crash',
 *   event: string,
 *   properties: Record<string, unknown>,
 * }} ValidatedTelemetryRecord
 */
/**
 * @typedef {{
 *   schemaVersion: 1,
 *   sentAt: string,
 *   events: ValidatedTelemetryRecord[],
 * }} ValidatedTelemetryBatch
 */

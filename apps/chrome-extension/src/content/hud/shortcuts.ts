type Key = Pick<
  KeyboardEvent,
  'key' | 'isComposing' | 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey' | 'getModifierState'
>;

const arrows = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

export function moveShortcuts(windows: boolean): string {
  const chord = windows ? 'Control+Alt+Shift' : 'Control+Alt+Meta';
  return arrows.map((key) => `${chord}+${key}`).join(' ');
}

export function movesHud(event: Key, windows: boolean): boolean {
  return (
    !event.isComposing &&
    !event.getModifierState('AltGraph') &&
    arrows.includes(event.key) &&
    event.ctrlKey &&
    event.altKey &&
    event.shiftKey === windows &&
    event.metaKey !== windows
  );
}

export function replyKeys(windows: boolean) {
  const key = windows ? 'Control' : 'Meta';
  const label = windows ? 'Ctrl+' : '⌘';
  return {
    previous: { label: `${label}←`, aria: `${key}+ArrowLeft ${key}+[` },
    next: { label: `${label}→`, aria: `${key}+ArrowRight ${key}+]` },
    copy: { label: `${label}C`, aria: `${key}+C` },
    dismiss: { label: 'Esc', aria: 'Escape' },
  };
}

export function replyShortcut(
  event: Key,
  windows: boolean,
): 'dismiss' | 'previous' | 'next' | 'copy' | null {
  if (event.isComposing || event.altKey || event.shiftKey) return null;
  if (!event.ctrlKey && !event.metaKey && event.key === 'Escape') return 'dismiss';
  if (event.ctrlKey !== windows || event.metaKey === windows) return null;
  switch (event.key.toLowerCase()) {
    case 'arrowleft':
    case '[':
      return 'previous';
    case 'arrowright':
    case ']':
      return 'next';
    case 'c':
      return 'copy';
    default:
      return null;
  }
}

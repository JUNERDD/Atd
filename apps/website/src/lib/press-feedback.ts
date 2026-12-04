/**
 * Page-wide press feedback for the Apple kit's controls, set up once from the root route: iOS
 * Safari applies `:active` only while some touch listener exists, so pressed states need one.
 * Returns the function that removes it.
 */
export function initPressFeedback(): () => void {
  const listener = () => {};
  document.addEventListener('touchstart', listener, { passive: true });
  return () => document.removeEventListener('touchstart', listener);
}

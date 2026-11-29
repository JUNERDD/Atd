/**
 * Blink's `ShadowRoot.getSelection()`, which TypeScript's DOM library does not declare: the
 * selection as seen from inside a shadow tree, a `Range` only while text in that tree is selected.
 * `document.getSelection()` cannot tell a selection in the HUD's closed shadow root from one on the
 * page. Optional, as it is not standard.
 */
interface ShadowRoot {
  getSelection?(): Selection | null;
}

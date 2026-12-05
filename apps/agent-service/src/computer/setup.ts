import { COMPUTER_ENGINE_FOR_KIND } from '@atd/agent-contracts';
import { type CallBase, type ToolAnswer } from './call-context.js';
import { computerDetails } from './details.js';

/**
 * Setup is available before a target is selected; it reveals no app or window contents. Apps run
 * on the engine built into Atd; websites need the browser engine's add-on, which also drives the
 * person's own Chrome through Atd for Chrome. `browser` is where a website opens when
 * `requestAccess` names none (chrome-channel.ts).
 */
export function computerSetup(ctx: CallBase): ToolAnswer {
  const { runtime } = ctx;
  const browser = ctx.snapshot.computer?.browser === 'chrome' ? 'chrome' : 'managed';
  // Where a website opens when requestAccess names no browser (`preparedTarget` in chrome-channel.ts).
  const opens =
    browser === 'chrome'
      ? "person's own Chrome through Atd for Chrome (this task came from it), with their signed-in sessions"
      : "person's own Chrome when they allowed the site in Atd for Chrome, else in the managed browser, Atd's separate profile";
  return {
    text: JSON.stringify({
      targets: [],
      reason: 'noTargetsSelected',
      host: runtime.coordinator.hostStatus().state,
      engines: {
        browser: { installed: runtime.engineInstalled(COMPUTER_ENGINE_FOR_KIND.browser) },
        desktop: { installed: runtime.engineInstalled(COMPUTER_ENGINE_FOR_KIND.native) },
      },
      browser,
      next: `Call requestAccess now for the application or website the task needs, with its name or URL and purpose. It applies the task approval mode, opens the approved target in the background and continues this run. Auto and Always save approved access in Settings → Computer use; Manual is temporary for this run. Apps need nothing installed; a website needs the browser engine, which the person installs in Settings → Computer use → Engines only if it is missing. Without target.browser a website opens in the browser this run already uses for it, else in the ${opens}; name target.browser only when the person asks for a browser, and never ask them to choose one. Do not bypass target authorization with shell scripts or other computer-control tools.`,
    }),
    details: computerDetails({ op: 'targets' }),
  };
}

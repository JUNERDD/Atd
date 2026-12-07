---
title: Computer use
description: Let Atd work in desktop apps and websites, or ask Atd on any webpage with Atd for Chrome. Set up permissions, approve access, follow along and stop it.
section: use
order: 8
updated: 2026-12-07
---

Computer use lets Atd work in desktop apps and on websites the way you would: it reads what is on screen, clicks, types, chooses menu commands and scrolls. It works only in the apps and sites you approve, in the background where it can, and it checks the result of each action before it goes on.

## What computer use can do

You ask in a task, for example to fill in a web form from a document or to update an entry in a desktop app. When Atd reaches the step that needs an app or a site, it asks for access, works there, and tells you what it did and anything it could not confirm. If a file tool or a terminal command can do the job directly, Atd uses that instead of the interface.

| Where Atd works                   | What it needs                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Mac apps                          | Nothing to install. Two macOS permissions: app control and Screen Recording.                                       |
| Windows apps                      | An approved target in your unlocked desktop session. Actions that need the foreground request your consent.        |
| Websites in a browser environment | The browser engine and Google Chrome. Atd uses a separate Chrome profile that it manages, never your everyday one. |
| Websites in your own Chrome       | The browser engine and Atd for Chrome. Atd works in your signed-in sessions, in tabs it keeps together.            |

You can also ask Atd to follow your screen during a task. macOS lets you pick a window or a display, up to four in all. Sharing is read only: Atd sees the pictures but cannot act through them. It needs a model that can read images, and it ends when the task ends or when you stop it in macOS.

## Set it up

There is no switch to turn computer use on: every task you start can use it. What it needs depends on where it works, and Settings › Computer use shows all of it.

### Permissions

In Mac apps, Atd needs two macOS permissions. Under Status in Settings › Computer use, a row appears for each one that is off, with Open System Settings beside it:

- **App control.** Allow Atd under Device Control and Data Access (Accessibility on earlier macOS versions), so it can read and operate the controls of apps.
- **Screen Recording.** Atd uses it to save pictures of a target as evidence.

Then, under Screen access in the same group, choose Prepare screen access. macOS may ask whether Atd can capture the screen, and preparing it here means the question never interrupts a task. If macOS asks again later, prepare it again. Until you do, a task works through the controls it can read and asks you to prepare screen access when it needs pictures.

### The browser engine

Websites need the browser engine, an add-on that is not part of the Atd download. Under Engines in Settings › Computer use, choose Install on Browser engine; the card shows the download size first. Atd downloads, checks and installs it while it runs, with no restart. Once installed, it updates itself when a new version of Atd needs a newer one. Remove deletes its files, and websites stop working until you install it again.

The engine works in Google Chrome, so install Chrome too. If Chrome is missing when you add a browser environment, Atd says so and offers Get Google Chrome.

### Screen understanding

Before each step, a model reads the latest pictures of the screens Atd works with. By default that is the task's own model (Follow task model). To use another model that can read images, choose it under Screen understanding › Vision model.

## Approve apps and websites

Atd asks for access to each app or site the first time a task needs it. How it asks depends on the task's permission level:

| Permission level | When a task needs a new app or site                             | Access                |
| ---------------- | --------------------------------------------------------------- | --------------------- |
| Manual approval  | You approve it.                                                 | For this run only     |
| Auto approval    | A review checks it against your task and asks you if it's risky | Saved for later tasks |
| Always allow     | Atd doesn't ask.                                                | Saved for later tasks |

Saved access is listed under Targets in Settings › Computer use, and later tasks use it without asking again, unless they run under Manual approval. Atd's actions inside a target follow the same level: reading never asks, Auto approval reviews actions that change something, and Manual approval asks you to approve them. [Your first task](/docs/first-task) explains the permission levels.

### Add a target yourself

You can also add a target before a task needs it. In Settings › Computer use, choose Add target:

- **Browser environment**, a website you sign in to. Enter a Name, a Start page and the Allowed sites, one per line; left empty, only the start page's site is allowed. Choose Add and sign in: Atd opens a separate Chrome profile just for this, you sign in there, and the environment is added when you finish. Atd won't open pages outside the allowed sites. This choice needs the browser engine.
- **Application**, an app whose windows Atd works in. Enter a Name, pick the app with Choose app…, then choose Add application. Atd then shows what it could read of the app without opening it: its open windows, whether it can read its controls and whether it can take pictures of its windows.

Each target's More menu offers Sign in again, for a browser environment, and Disconnect. Disconnecting takes away saved access: tasks and automations can no longer use the target, and automations authorized for it stop until you authorize them again. A browser environment keeps its sign-in data.

## Work in your own Chrome

With Atd for Chrome, you can ask Atd about any webpage you are reading and let it work in your own Chrome—or a compatible signed Chromium browser—signed in as you. Driving sites needs the browser engine too. Atd keeps the extension in a local folder and updates it with the app. Find that folder in Settings › Computer use › Atd for Chrome, then load it in your browser.

On Windows the host checks the signed browser product and its live connection. Registration covers Chrome, Edge, stable Brave and the existing Arc desktop package. Arc’s publisher says its desktop apps will stop working on December 22, 2026. [Arc sunset timeline](https://resources.arc.net/hc/en-us/articles/44412972248471-Arc-Sunset-Key-Dates-and-What-to-Expect)

1. Open `chrome://extensions` and turn on Developer mode.
2. Click Load unpacked and choose the folder Atd shows.
3. Click Atd for Chrome in the toolbar, choose Connect…, then confirm in Atd after checking that both sides show the same 4-character code.

The connected profile then appears under Atd for Chrome with the number of sites you allowed. To connect another profile, load Atd for Chrome in it and choose Connect… there. In the extension panel's More › Extension Settings…, you can choose whether clicking the toolbar button opens Ask on This Page or Open Side Panel, open `chrome://extensions/shortcuts` to change shortcuts, and remove allowed websites.

### Ask Atd on any webpage

You don't have to leave a webpage to start a task about it:

- **Open the in-page ask:** Press ⇧ ⌘ K (customizable at `chrome://extensions/shortcuts`, including combinations such as ⌥ ⌘ K) or click the Atd for Chrome toolbar button.
- **Attach or omit the page:** The current page is attached as a chip by default. Remove it (Don't include this page) to send a request without the page.
- **Pick page elements:** Click Pick an element on the page to outline elements under your pointer and click up to 5 to attach alongside the page (press Esc to stop picking). Removing the page chip removes its picked elements.
- **Side panel fallback:** On restricted pages where extensions can't inject overlays—such as `chrome://` pages, the new tab page, the Chrome Web Store or other extensions' pages—clicking the toolbar button opens Chrome's side panel instead. Your request goes without the page, and Atd opens the sites it needs.
- **Follow and continue in the HUD card:** Replies stream live into a floating HUD card on the page. While a run works, the card offers Stop and Take over; when it finishes, it offers Copy, Reply (to continue the same conversation from your current tab), Open in Atd and Save as automation.
- **Page through earlier answers:** Multi-turn conversations show a pager such as `2 / 3` at the top of the HUD card. While focus is on the card, press ⌘ ← or ⌘ → (or ⌘ [ and ⌘ ]) to step through turns, ⌘ C to copy the answer shown, and Esc to dismiss the card.

### Browser tasks and controls

Atd picks the browser for each site itself. A site you allowed in Atd for Chrome, or any site for a task you started from Atd for Chrome, opens in your Chrome; other sites open in a browser environment. Name a browser in your request if you want a particular one.

Working in your own Chrome is stricter:

- Atd reads and drives only the tabs it puts in the `Atd` tab group. Your other tabs, bookmarks, history and cookies stay untouched.
- Chrome shows its debugging bar while Atd works; clicking Cancel there stops the run.
- A new site always asks you (Allow for this run, Always allow site or Don't allow), and Atd asks before every submission (Allow once or Don't allow), whatever the permission level. You can also allow or remove the current site from the panel's More menu.
- While Atd works on a tab, choose Take over on the HUD to take control yourself—for example on a sign-in page—and Atd waits until you choose Hand back.
- Tasks started from Chrome appear in Atd's Tasks list under the Browser extension filter.
- Automations never use your own Chrome; unattended website automations run only in a browser environment.

## Follow along while it works

Atd works in the background: it does not move your pointer, take your keyboard or bring windows forward. In a task you start, when the background cannot do a step in an app, Atd briefly brings the app forward, sends that step's clicks and keys straight to it, then switches back to the app you were using. Your pointer stays where it is, and the step shows Foreground in the conversation. Websites always stay in the background. While you are typing or clicking in the app or tab Atd needs, it waits until you are done.

You can watch in several places:

- **The conversation** lists each step as it happens, such as Clicking or Filling in, then how it ended: Done and checked, Result unconfirmed, Result unknown, Not carried out or Nothing changed. A step can show the Latest view of the target, a picture saved at that moment.
- **Screen Monitor.** While a task works with screens, the capsule above the composer shows Monitor 1 screen, or the number it uses. It opens the Screen Monitor window with a live picture of each one; Keep on Top keeps the window above the others. Closing it stops nothing.
- **The live pointer.** Show live pointer, on by default under Controls in Settings › Computer use, marks where Atd is working in a target you can see. It changes only what you see.
- **In your own Chrome**, an overlay on the page shows the current step with Take over and Stop. Take over hands the tab to you, and Atd waits until you choose Hand back.

## Stop computer use

- **One task.** Choose Stop task in the task panel. Atd stops that task's work in apps and websites.
- **Everything.** In Settings › Computer use, under Controls, choose Stop all. It ends everything Atd is doing on websites and apps, in tasks and automations alike.
- **In your own Chrome.** Choose Stop on the page's overlay, or Cancel on Chrome's debugging bar.
- **For good.** Disconnect the target under Targets, or the profile under Atd for Chrome. A shared screen stops when the task ends, or when you stop sharing in macOS.

Stopping does not undo actions that already ran. Check the app or site if a step was cut short.

## When Atd needs you

Some steps only you can do. Atd stops there and the conversation says what to do, such as "Do this step yourself in Calendar, then tell Atd to continue." That happens for:

- Drag and drop, and anything that needs the pointer to rest over something.
- Areas an app draws itself, such as a canvas or a video, with no controls Atd can reach.
- Password fields, which take only your own typing.
- A minimized window, a window on another Space or in full screen. Atd does not restore windows or switch Spaces.
- A locked desktop session. Unlock it and tell Atd to continue.

When Atd cannot confirm whether an action worked, it marks the step Result unknown or Result unconfirmed and never repeats it on its own. Later actions in that app or site wait. Look at it yourself, fix anything that is wrong, then choose Mark as checked on the step and confirm with I checked it. Tell Atd to continue.

If an action changed something of yours, such as the app in front, the clipboard or the Space you were on, Atd puts back what it can and lists it under What changed for you. When that stops the action, Atd leaves the target alone until you check it and tell Atd to continue.

## Limits

- Atd acts only in the apps and sites approved for the task, and in a browser environment only on its allowed sites.
- It cannot hover, drag between windows or apps, or act while your desktop session is locked, and it never opens context menus.
- Unless the model is checked for acting on pictures of the screen, Atd works only through the controls it can read and the text it recognizes. A control it can only see, such as an icon without text, is a step for you.
- A task can use up to eight apps and sites in one run. Only the task itself can ask for new access; its subagents cannot.
- Only one copy of Atd at a time can act on apps and websites.
- Automations cannot ask for access. To repeat computer work on a schedule, do it once in a task and ask Atd to turn the task into an automation. Then, in Settings › Automations, choose Run trial and, once the trial passes, Save and authorize. In this version automations work only on websites in a browser environment: under Status, Apps shows Ready for tasks; not yet for automations.

## Related

- [Automations](/docs/automations): schedules, triggers and where runs appear.
- [Install and set up](/docs/install): every permission Atd asks for.
- [Computer use](/features/computer-use) on the features page.

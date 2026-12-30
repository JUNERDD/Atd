---
title: Selected text and screenshots
description: Use the selection toolbar on text you select in any app, and take screenshots, long screenshots and recordings to ask Atd about or run commands on.
section: use
order: 2
updated: 2026-12-05
---

You don't have to copy things into the task panel to work on them. Atd can start from text you select in any app, from a screenshot or a long screenshot, and from a screen recording. This page shows each way in, what you can do with what you captured, and the macOS permissions they need.

## The selection toolbar

Hold ⌥ Option while you select text in another app, and the selection toolbar appears next to the pointer. It offers:

- **Ask Atd:** opens the task panel with the selected text quoted in the message box. Write your question and send it.
- **Your commands:** a button for each command shown on the selection toolbar, such as Translate, Polish writing and Summarize. Commands that don't fit are under More.

A command with options has a chevron beside it. Click the chevron to pick its values and, under When done, where the answer goes; click the command itself to run it with the values you used last.

A command you run from the toolbar works on the selected text as its shortcut would: its progress shows on the island, Esc cancels it, and its answer goes where the command says. Translate and Polish writing, for example, write their result over your selection. To choose which commands the toolbar offers, turn on Selection toolbar in other apps under Show in in a command's editor. [Commands and shortcuts](/docs/commands#from-other-places) explains Show in.

### Choose when it appears

The toolbar's settings are under Selection toolbar in Settings › General:

| Setting                          | Choices                                                         | Starts as           |
| -------------------------------- | --------------------------------------------------------------- | ------------------- |
| Show toolbar when selecting text | On or off                                                       | On                  |
| Bring up the toolbar             | Hold keys, On any selection, or Press keys twice                | Hold keys           |
| Activation keys                  | ⌥ Option, ⌘ Command or ⇧ Shift, alone or together               | ⌥ Option            |
| Show first                       | Full toolbar, or a small icon that expands on click or on hover | Full toolbar        |
| Position                         | Next to the pointer, Above the selection or Below the selection | Next to the pointer |
| Excluded apps                    | Apps where the toolbar never appears, up to 100                 | None                |

With Press keys twice, pressing the activation keys twice turns the toolbar on or off for your selections, and it starts off each time Atd opens. While it is on, a small HUD near the bottom of the screen says so, unless you turn off Show status HUD. Atd's menu, which you open by right-clicking the menu bar icon, then also has Show Toolbar for Selections.

To stop the toolbar everywhere, turn off Show toolbar when selecting text. To keep it out of one app, choose Add app… under Excluded apps.

## Take a screenshot

Start a screenshot in one of these ways:

- Press ⌘ ⇧ 2 in any app, the Take screenshot shortcut.
- Click Take a screenshot on the mini panel at the edge of your screen.
- In the task panel, choose Attach context › Screenshot or recording.

Atd highlights the window or interface element under the pointer. Click to take it, or drag to select an area. The bar at the bottom of the screen lists the keys you can use:

| Key    | What it does                          |
| ------ | ------------------------------------- |
| ⌘ A    | Selects the whole screen.             |
| R      | Reuses the last area on this display. |
| ⌘ ↓    | Starts a long screenshot of the area. |
| Return | Takes the screenshot.                 |
| Esc    | Goes back a step, or cancels.         |

The same bar switches between Screenshot and Record.

Once you have an area, the annotation tools appear beside it: Rectangle, Ellipse, Arrow, Line, Pen, Highlighter, Text, Step Number, Spotlight and Mosaic, which covers what others shouldn't see. Atd remembers your annotation style across captures, including Spotlight backdrop dim opacity (and ellipse or rectangle shape) and the Step Number sequence format (`1·2·3` or `A·B·C`, while the starting number resets per capture). Then finish with one of these:

- **Done**, clicking ✓, pressing Return or double-clicking the selection does what Screenshot confirmation in Settings › General › Screenshots and recording says. It starts as Attach to composer and copy: the task panel opens with the screenshot attached to the message box, and the screenshot is on the clipboard too. The other choices are Attach to composer only and Copy to clipboard only. For screenshots started from the task panel's `+ › Screenshot or recording`, ✓ always attaches to that composer unless you turn on Apply to composer "+ › Screenshot or recording" in Settings › General › Screenshots and recording.
- **Copy**, or ⌘ C, copies the annotated screenshot and closes.
- **Save**, or ⌘ S, saves it. Save location, under Screenshot in Settings › General › Screenshots and recording, starts as Ask each time; Choose folder… saves straight to a folder.
- **Pin on Screen**, or ⌘ P, keeps the screenshot floating on top of your other windows.

## Ask about a screenshot

A screenshot you start with ⌘ ⇧ 2 or from the mini panel also gets the screenshot toolbar, with:

- **Ask Atd:** type a question about the screenshot and send it, or send nothing to ask what is happening in it. The capture closes and the answer appears on the island, over the app you were in.
- **Your commands:** the ones shown on the screenshot toolbar, at first Explain screenshot, Translate screenshot, Summarize screenshot and Screenshot to Markdown. Click one to run it on the screenshot.
- **More:** the commands that don't fit and, last, Customize Screenshot Toolbar…, which opens Settings › Commands.
- **Copy Text:** copies the text Atd recognizes in the area.
- **Cover Sensitive Info:** appears when Atd finds email addresses, phone numbers, keys or card numbers, and covers each with a mosaic.

## Run commands on text in a screenshot

Choose Select Text on the screenshot toolbar to work with the text in the screenshot. Atd recognizes it and switches to text mode, where you pick what a command should read:

- Click a paragraph to pick it.
- Drag over empty space to pick several paragraphs.
- Drag over text to select characters.

Then run one of the commands shown on Text in a screenshot. At first these are the commands whose Input source is Selected text, such as Translate and Summarize. A command reads what you picked, or all the text when you picked nothing, and the screenshot stays open while it runs.

- Translate and Polish writing replace the text on the image. Hold ⌥ Option to see the original.
- A command set to Mark the selected text highlights and numbers what matters on the image.
- Other answers show on a result card beside the screenshot. Results, or ⌥ ⌘ I, shows or hides it.

What a command changes on the image are ordinary annotations, so you can move, edit or undo them, and they are copied with the screenshot. Text under a mosaic never reaches a command.

## Take a long screenshot

A long screenshot captures content taller than the screen, such as a web page or a long document.

1. Start a screenshot and select the area that scrolls.
2. Choose Long screenshot, or press ⌘ ↓.
3. Scroll the content, and Atd keeps adding to the screenshot. To let Atd scroll, press Space for Auto-scroll, and press it again to pause.
4. Press Return or choose Done. Esc goes back.

A long screenshot can't span more than one display, and the area must not be too small; the Long screenshot button says why when it is off.

Done opens the Long Screenshot card, unless you change Long screenshot confirmation in Settings › General › Screenshots and recording to Copy to clipboard and close or Save and close. On the card you can:

- Drag the start and end of the kept range to trim it.
- Cover Sensitive Info, Annotate, or open Full Screen Preview with Space, where you can also select text and run commands on it.
- Ask a question, or pick a suggestion such as Summarize the key points or Turn it into a table.
- Save, Copy, or Attach to Conversation.

What Atd Will Read shows what a question or an attachment sends: the kept range page by page, with the text recognized on it. Covered parts aren't sent.

## Record the screen

1. Press ⌘ ⇧ 3, the Record screen shortcut, or start a screenshot and switch the bar to Record.
2. Select an area, a window or the whole screen. Options on the bar sets the microphone, system audio, a countdown, the quality, the frame rate and what happens After Recording.
3. Press Return, or choose Start recording.
4. To stop, choose Stop Recording, or press ⌃ ⌘ Esc in any app.

A recording starts without microphone or system audio, shows the pointer, clicks and keystrokes, and uses no countdown. Atd remembers what you choose for the next one.

When it ends, the Screen Recording card opens, unless After Recording says otherwise. Trim the kept range, ask a question such as _Write reproduction steps_, or choose Save, Copy or Attach to Conversation. Steps Atd Will Read lists what Atd works from: the clicks, typing and app switches in the kept range, the screen at each step, and what you said, transcribed. The video file itself isn't sent to the model.

## Permissions

Allow Atd in System Settings › Privacy & Security under each permission a feature needs. Welcome Guide… in Atd's menu also walks you through them.

| Permission                      | What needs it                                                                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Device Control and Data Access  | The selection toolbar, writing answers into other apps, double-tap shortcuts, picking interface elements in a screenshot and Auto-scroll |
| Screen & System Audio Recording | Screenshots, long screenshots and screen recordings                                                                                      |
| Microphone                      | Recording your voice with a screen recording                                                                                             |
| Speech Recognition              | Turning what you say during a recording into text                                                                                        |

On earlier macOS versions, Device Control and Data Access is called Accessibility. Without it, Settings › General › Selection toolbar shows App control access needed with Open System Settings, and a screenshot finds whole windows but not the elements inside them. After you allow Screen & System Audio Recording, macOS may ask you to reopen Atd.

## Related

- [Commands and shortcuts](/docs/commands): create the commands these toolbars run, and decide where each one shows.
- [Your first task](/docs/first-task): what happens after a screenshot lands in the message box.
- [Selection toolbar](/features/selection-toolbar) and [Screen capture](/features/screen-capture): what each feature is for.

/**
 * The native bridge's write-back calls (`NativeTextCalls`, part of `NativeCalls` in `calls.ts`), the
 * write target the `shortcut.command` event (`contract.ts`) carries, and the progress HUD's
 * event (`NativeTextEvents`, part of `NativeEvents`): a command run from another app (its shortcut
 * or the selection toolbar) can write its answer back into that app, and one that does so without
 * the panel shows its progress in the shell's glass status HUD. Loaded by the export script
 * with Node's type stripping, so it imports nothing but TypeBox and its sibling contract files (by
 * their `.ts` names) and uses only erasable TypeScript syntax.
 */
import { Type } from 'typebox';
import {
  CommandArgumentsSchema,
  CommandOptionsSchema,
  CommandOutputOptionSchema,
} from './command-options.ts';
import { CommandReviewSchema, MAX_REVIEW_VERSIONS, ReviewAdjustSchema } from './command-review.ts';
import { NativeFileRefSchema } from './file-calls.ts';
import { Empty, MAX_CAPTURE_LENGTH, MAX_NATIVE_TEXT_LENGTH } from './primitives.ts';

/** A write target's opaque id (`NativeWriteTargetSchema.id`). */
const WriteTargetId = Type.String({ minLength: 1, maxLength: 128 });

/**
 * The text field a summon found focused in another app, recorded before the panel could take the
 * focus. Swift keeps it for a while under `id` (an opaque token); `app` is the app's display name,
 * for labels such as "Replace in Notes". `writable` is false when Accessibility showed the focused
 * element cannot take text (a read-only text view, web content outside an editable region, an
 * element that is not text at all), so nothing is written there; it is true otherwise, including
 * when the shell cannot tell, and then the write itself says whether the text went in.
 * `selectionKind` distinguishes a table region from text when the app's selection or copied
 * HTML exposes it. Cell replacement uses one paste; inserting after cells shows the result
 * card so the user can choose a destination. Unknown copied selections do the same. Absent
 * on older hosts, which treated all as text.
 */
export const NativeWriteTargetSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 128 }),
    app: Type.String({ minLength: 1, maxLength: 255 }),
    writable: Type.Boolean(),
    /** Cells and unknown selections support replacement; "after" needs a destination. */
    selectionKind: Type.Optional(
      Type.Union([Type.Literal('text'), Type.Literal('cells'), Type.Literal('unknown')]),
    ),
  },
  { additionalProperties: false },
);

/**
 * What the island's `compose` card hands over (`commandProgress.action`): `text`, typed in place of
 * the selection (empty when only files were attached), and `files`, the screenshots and files the
 * shell attached and imported as resources, in the order they were added. The page checks both
 * against the command as it would a capture and an attachment.
 */
export const ComposedInputSchema = Type.Object(
  {
    text: Type.String({ maxLength: MAX_CAPTURE_LENGTH }),
    files: Type.Array(NativeFileRefSchema, { maxItems: 10 }),
  },
  { additionalProperties: false },
);

/** How a write went (`text.write`, `text.writeFocused`): in, or refused for `reason`. */
const TextWriteResultSchema = Type.Union([
  Type.Object({ ok: Type.Literal(true) }, { additionalProperties: false }),
  Type.Object(
    {
      ok: Type.Literal(false),
      reason: Type.Union([
        Type.Literal('notTrusted'),
        Type.Literal('targetGone'),
        Type.Literal('targetChanged'),
        Type.Literal('noSelection'),
        Type.Literal('secureInput'),
        Type.Literal('failed'),
        Type.Literal('interrupted'),
        Type.Literal('unsupportedSelection'),
      ]),
    },
    { additionalProperties: false },
  ),
]);

export const NativeTextCalls = {
  /**
   * Writes `text` into the target app: over the selection recorded with the target (`selection`),
   * right after it (`afterSelection`), or at the focus (`cursor`, replacing a selection there like
   * typing). Swift hides the panel, brings the target app forward, restores its focused field and
   * selection, and pastes through the clipboard. A selection the summon read by a simulated ⌘C
   * (where Accessibility showed none) has no range to restore: the text goes over it as the app
   * still has it, or after it once Right Arrow collapsed it to its end, all at once. `typing` is the user's typing setting: on, the
   * text arrives like typing, a few characters at a time, in larger pieces for long text or a slow
   * field so the last of it is in within two seconds once writing starts, whatever its length; it
   * arrives all at once when off, whenever the system reduces motion, and in a field whose caret
   * cannot be followed. Each piece counts as in once the field's caret moved past it, and the call
   * resolves once the last of it is in; a piece the field does not take in time ends the write as
   * `failed` (the first) or `interrupted` (a later one). The clipboard is restored after a
   * complete write; a write that stopped short leaves its last piece there instead, so a paste still
   * in flight cannot insert the user's own clipboard. `animation` is the user's typing animation
   * setting: on, the text leaves a trace over the field as it lands, drawn by the shell on a window
   * of its own and never waited for: a glow at the insertion point and a wash behind each piece
   * while it arrives like typing, or behind the whole text once it is in when it arrives at once.
   * The trace needs the field's caret, so a field whose caret cannot be followed gets none, and
   * under reduced motion only the wash shows. A refusal
   * changes nothing: `notTrusted` (no Accessibility), `targetGone` (unknown or expired target, or
   * the app quit), `targetChanged` (the field or its selection can no longer be restored),
   * `noSelection` (a selection action on a target that recorded none), `secureInput` (a password
   * field or secure input is on), `unsupportedSelection` (inserting after a cell region has no
   * text insertion point), `failed` (anything else). Cell regions use one paste and never a
   * Right Arrow to collapse the selection. `interrupted` is not a refusal: the
   * user pressed a key, clicked, or switched apps while the text was arriving, so only its
   * beginning was written.
   */
  'text.write': {
    params: Type.Object(
      {
        target: WriteTargetId,
        mode: Type.Union([
          Type.Literal('selection'),
          Type.Literal('afterSelection'),
          Type.Literal('cursor'),
        ]),
        text: Type.String({ minLength: 1, maxLength: MAX_NATIVE_TEXT_LENGTH }),
        typing: Type.Boolean(),
        animation: Type.Boolean(),
      },
      { additionalProperties: false },
    ),
    result: TextWriteResultSchema,
  },
  /**
   * Shows the progress HUD of a command that runs without the panel and writes its answer back (a
   * light launch), keyed by its write target `target`: the selection toolbar's glass status HUD at
   * the bottom centre of the display under the pointer, which yields its place meanwhile. It never
   * takes the focus, except in `choose`. `working`: an activity indicator, `command` (the command's
   * name), `summary` (the values it runs with, which a click reopens as `change`; absent: none
   * shown), an Esc hint and a close button that cancels; Escape cancels too while it shows,
   * without reaching the app. `choose`: the command's `options` and where its answer goes
   * (`output`) as a card the keyboard drives, answered by `run` (with every value), `edit` or
   * `cancel`. `compose`: a command launched with nothing selected, as a card that takes the
   * keyboard: `command` (its name) over a note that nothing is selected, a text field for the
   * text that stands in for the selection, and, when `attach` is true (the command takes files),
   * a control that attaches a screenshot or files, which the shell captures or picks and imports
   * itself, up to 10, listed under the field with a way to remove each; answered by `run` or
   * `open` (with `compose`, what was typed and attached) or `cancel`. Taking a screenshot or
   * picking files leaves the card up and gives it the keyboard back. `notice`: `message` with Open and a
   * close button that dismisses it, gone by itself after a few seconds. `answer`: the run's
   * `answer` where it could not be written (its target is not `writable`, or the write was
   * refused), as a card titled `command` with `note` (why it was not written; absent: nothing
   * said) under the title, the answer scrolling within the card and selectable, Copy, Open and a
   * close button; it takes the keyboard (Escape closes it, ⌘C copies the whole answer while none
   * of it is selected) and stays until it is acted on or replaced. Copy and close are the
   * shell's own: Copy puts the answer on the clipboard and confirms it in place before the card
   * goes. Insert and Replace are the shell's own too: Insert shows while the person's focus (in
   * the frontmost app other than Atd, followed while the card shows) is a field that can take
   * text, and Replace as well while that field has a selection; the primary of them (Replace when
   * shown) takes Return. A press writes the answer into that field as `text.write` would
   * (`cursor` or `selection`, with the `typing.set` settings), showing writing and then done, and
   * the card goes; a refused write brings the card back with why, and one that stopped partway
   * puts the whole answer on the clipboard and says so in a notice. With `streaming` the answer
   * is still coming (a run whose answer lands on the card, shown as it grows): the answer follows
   * its newest text, Stop (`stop`, Escape too) takes the place of Copy, Insert and Replace, and
   * the close button cancels the run (`cancel`); after `stop` the card stays until the page shows
   * what came, and the page's next show without `streaming` settles it. With `review` (the
   * command's answer waits for review, `command-review.ts`) the answer card is the review card:
   * it also shows the original and the answer's changes, steps between versions (`version`),
   * offers Regenerate (`regenerate`), stops a pending version (`stop`), and takes an adjustment
   * (typed text, chosen suggestions, changed options, all staged on the card until it is sent,
   * `adjust`); none of these takes the card away, and the page answers each with a show. While a
   * version is pending the card has a page for it after the `count` kept ones (`version` is
   * `count` + 1 on it), whose `answer` is what came of it so far, empty before any did; it streams
   * as `streaming` does, and Copy and the writes act on kept versions only. While
   * a field has a selection the card's Insert writes after it (`afterSelection`) rather than at
   * the focus. One HUD shows at a time: a show for another target replaces it, one for the same
   * target changes it in place. Only the panel's page may call it.
   */
  'commandProgress.show': {
    params: Type.Object(
      {
        target: WriteTargetId,
        state: Type.Union([
          Type.Object(
            {
              phase: Type.Literal('working'),
              command: Type.String({ minLength: 1, maxLength: 200 }),
              summary: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
            },
            { additionalProperties: false },
          ),
          Type.Object(
            {
              phase: Type.Literal('choose'),
              command: Type.String({ minLength: 1, maxLength: 200 }),
              options: CommandOptionsSchema,
              output: CommandOutputOptionSchema,
            },
            { additionalProperties: false },
          ),
          Type.Object(
            {
              phase: Type.Literal('compose'),
              command: Type.String({ minLength: 1, maxLength: 200 }),
              attach: Type.Boolean(),
              voiceWhenEmpty: Type.Optional(Type.Boolean()),
              shortcutId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
              commandRevision: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
            },
            { additionalProperties: false },
          ),
          Type.Object(
            {
              phase: Type.Literal('notice'),
              message: Type.String({ minLength: 1, maxLength: 500 }),
            },
            { additionalProperties: false },
          ),
          Type.Object(
            {
              phase: Type.Literal('answer'),
              command: Type.String({ minLength: 1, maxLength: 200 }),
              // Empty only on a review card's page of a pending version, before any of it came.
              answer: Type.String({ maxLength: MAX_NATIVE_TEXT_LENGTH }),
              note: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
              review: Type.Optional(CommandReviewSchema),
              streaming: Type.Optional(Type.Boolean()),
            },
            { additionalProperties: false },
          ),
        ]),
      },
      { additionalProperties: false },
    ),
    result: Empty,
  },
  /**
   * Writes `text` where the person's focus is now, as the answer card's Insert and Replace do
   * (the panel's own write buttons, which follow `text.writeOffer`): into the focused field of the
   * frontmost app other than Atd, or of the last one while Atd is frontmost, captured afresh at
   * the press rather than restored from a recorded target. `cursor` writes at the focus,
   * `selection` over its selection, `afterSelection` right after it; `typing` and `animation` as
   * `text.write`. It refuses as `text.write` does: `targetGone` when there is no such app or
   * field, `noSelection` for a selection mode where the field has none, and so on.
   */
  'text.writeFocused': {
    params: Type.Object(
      {
        mode: Type.Union([
          Type.Literal('selection'),
          Type.Literal('afterSelection'),
          Type.Literal('cursor'),
        ]),
        text: Type.String({ minLength: 1, maxLength: MAX_NATIVE_TEXT_LENGTH }),
        typing: Type.Boolean(),
        animation: Type.Boolean(),
      },
      { additionalProperties: false },
    ),
    result: TextWriteResultSchema,
  },
  /**
   * Takes the progress HUD of `target` off the screen; the HUD of another target stays.
   * `text.write` does the same for its target before it brings the app forward.
   */
  'commandProgress.hide': {
    params: Type.Object({ target: WriteTargetId }, { additionalProperties: false }),
    result: Empty,
  },
};

/** The write-back posts, part of `NativePosts` in `contract.ts`. */
export const NativeTextPosts = {
  /**
   * The user's typing settings (`text.write` `typing` and `animation`), after load and on every
   * change. The shell reads them when a command is summoned, before any write: a summon from a
   * Chromium browser prepares the browser's text geometry only while the animation is on (none
   * until the first post).
   */
  'typing.set': Type.Object(
    { typing: Type.Boolean(), animation: Type.Boolean() },
    { additionalProperties: false },
  ),
};

export const NativeTextEvents = {
  /**
   * The person acted on the progress HUD of `target` (`commandProgress.show`): `cancel` (its
   * cancel button, or Escape) while it showed `working`, the close button of an answer card while
   * it streams (the HUD goes; `stop`, its Stop or Escape, keeps it), or the options card closed in
   * `choose`; `open` (its Open button) on a notice or an answer card; `change` (the values summary) while `working`; `run`
   * (with `arguments`, every value the card shows) or `edit` (an input option handed to the panel)
   * in `choose`, and `pick` (with `arguments`) whenever the card's choices or toggles change there,
   * the card staying up, so the page remembers them at once; `run` (Return or its Run button) or `open` (Open in Atd) with `compose` in
   * `compose`, or `cancel` (Escape or its close button). On the review card: `regenerate`
   * (↻ or ⌘R), `adjust` (with `adjust`, what the card staged), `version` (with `version`, the
   * one to show, the pending version's page too) and, while a version is pending, `stop`; `close` once the review card went away
   * on its own (closed, copied, or written, whatever the write's outcome), so the page lets the
   * review go. After `change` the page shows `choose` for the same target; after `pick`, `stop`
   * and the review card's other actions the card is still up; after any other action the HUD is
   * already gone. Sent to the panel only.
   */
  'commandProgress.action': Type.Object(
    {
      target: WriteTargetId,
      action: Type.Union([
        Type.Literal('cancel'),
        Type.Literal('open'),
        Type.Literal('change'),
        Type.Literal('run'),
        Type.Literal('edit'),
        Type.Literal('pick'),
        Type.Literal('regenerate'),
        Type.Literal('adjust'),
        Type.Literal('version'),
        Type.Literal('stop'),
        Type.Literal('close'),
      ]),
      arguments: Type.Optional(CommandArgumentsSchema),
      compose: Type.Optional(ComposedInputSchema),
      voiceSessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
      adjust: Type.Optional(ReviewAdjustSchema),
      version: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_REVIEW_VERSIONS })),
    },
    { additionalProperties: false },
  ),
  /**
   * What the panel's write buttons offer where the person's focus is now, as the answer card's
   * Insert and Replace follow it (`AnswerFocusWatch`): `offer` while that focus is a field that
   * can take text, in `app`, with `replaces` while it has a selection; absent while it cannot.
   * The focus followed is the frontmost app's other than Atd, or the last one's while Atd is
   * frontmost. Sent to the panel once it is shown and on every change while it shows; only
   * whether the field takes text and has a selection is read, never its text.
   */
  'text.writeOffer': Type.Object(
    {
      offer: Type.Optional(
        Type.Object(
          { app: Type.String({ minLength: 1, maxLength: 255 }), replaces: Type.Boolean() },
          { additionalProperties: false },
        ),
      ),
    },
    { additionalProperties: false },
  ),
};

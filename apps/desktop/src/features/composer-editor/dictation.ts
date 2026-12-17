import {
  ChangeSet,
  StateField,
  Transaction,
  type EditorSelection,
  type Text,
} from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { Decoration, EditorView, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { editorDraft } from './chip-state';
import { chipDecorations } from './chip-decorations';
import type { ComposerDraft } from './draft';
import { dismissTrigger } from './trigger-field';
import { commonPrefix, speechWords } from '../voice/reveal';

const active = new WeakMap<EditorView, Dictation>();
let generation = 0;

/** Only new speech fades in. The text itself stays editable, including during the fade. */
export const dictatedWords = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    if (!tr.docChanged) return marks;
    // Redrawing adjacent nodes can detach WebKit's marked range mid-composition.
    if (tr.isUserEvent('input.type.compose')) return marks.map(tr.changes);
    if (tr.isUserEvent('input.dictate.commit') || !tr.isUserEvent('input.dictate'))
      return Decoration.none;
    const add: ReturnType<Decoration['range']>[] = [];
    tr.changes.iterChanges((_a, _b, from, _end, inserted) => {
      for (const part of speechWords(inserted.toString())) {
        if (part.step === undefined) continue;
        const start = from + part.from;
        const mark = Decoration.mark({
          attributes: {
            'data-sd-animate': '',
            'data-voice-step': String(part.step),
            'data-voice-offset': String(start),
          },
        });
        add.push(mark.range(start, start + part.text.length));
      }
    });
    return marks.map(tr.changes).update({ add, sort: true });
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function trackSpeech(update: ViewUpdate) {
  return active.get(update.view)?.track(update);
}

/** The editor has applied the IME's committed text and any pending draft change. */
export function resumeSpeech(view: EditorView) {
  active.get(view)?.resume();
}

/** A replacement draft owns a new document, even when both documents are empty. */
export function detachSpeech(view: EditorView) {
  const current = active.get(view);
  active.delete(view);
  current?.notifyDetached();
}

export function selectsChip(view: EditorView) {
  const { from, to } = view.state.selection.main;
  let overlap = false;
  view.state.field(chipDecorations).between(from, to, (start, end) => {
    if (from < end && to > start) overlap = true;
  });
  return overlap;
}

/**
 * Rebase recognizer snapshots over concurrent keyboard edits. The rollback represents only
 * speech, so draft persistence and Escape retain edits even inside a revised phrase.
 */
export class Dictation {
  private doc: Text;
  private selection: EditorSelection;
  private follow = true;
  private heard = '';
  private edits: ChangeSet;
  private rollback: ChangeSet;
  private queued: (() => void) | null = null;
  private closing = false;
  readonly target;
  constructor(
    private view: EditorView,
    draftKey: string,
    private display: (draft: ComposerDraft | null) => void,
    private onDetach?: () => void,
  ) {
    const { doc, selection } = view.state;
    this.doc = doc;
    this.selection = selection;
    this.edits = this.rollback = ChangeSet.empty(doc.length);
    const { from, to } = selection.main;
    this.target = {
      kind: 'composer' as const,
      draftKey,
      editorGeneration: ++generation,
      version: 0,
      from,
      to,
    };
    active.set(view, this);
    view.focus();
  }
  notifyDetached() {
    this.onDetach?.();
  }
  get current() {
    return (
      this.view.dom.isConnected &&
      this.view.state.doc === this.doc &&
      active.get(this.view) === this
    );
  }
  track(update: ViewUpdate) {
    if (update.startState.doc !== this.doc) return;
    this.doc = update.state.doc;
    const speech = update.transactions.some((tr) => tr.isUserEvent('input.dictate'));
    if (speech) this.rollback = update.changes.invert(update.startState.doc).compose(this.rollback);
    else {
      if (update.docChanged || update.selectionSet) this.follow = false;
      if (update.docChanged) {
        this.edits = this.edits.compose(update.changes);
        this.rollback = this.rollback.map(update.changes);
      }
    }
    if (update.docChanged && !this.closing) this.display(editorDraft(update.state));
    return editorDraft(update.state, this.rollback.apply(this.doc));
  }
  // The latest snapshot supersedes anything still waiting for the same composition.
  whenReady(apply: () => void) {
    this.queued = apply;
    this.resume();
  }
  resume() {
    if (this.view.compositionStarted) return;
    const apply = this.queued;
    this.queued = null;
    apply?.();
  }
  snapshot(text: string) {
    if (!this.current) return false;
    const { view } = this;
    if (text !== this.heard && text.trim()) {
      const start = this.selection.main;
      const prefix = commonPrefix(this.heard, text);
      const change = ChangeSet.of(
        {
          from: start.from + prefix,
          to: this.heard ? start.from + this.heard.length : start.to,
          insert: text.slice(prefix),
        },
        this.edits.length,
      );
      const changes = change.map(this.edits, true);
      const next = this.edits.map(change);
      const tr = view.state.update({
        changes,
        selection: this.follow
          ? { anchor: next.mapPos(start.from + text.length, -1) }
          : view.state.selection.map(changes),
        userEvent: 'input.dictate',
        annotations: Transaction.addToHistory.of(false),
        effects: dismissTrigger.of(null),
        scrollIntoView: this.follow,
      });
      if (tr.newDoc.length !== changes.newLength) return false;
      this.heard = text;
      this.edits = next;
      view.dispatch(tr);
    }
    return true;
  }
  close(keep: boolean) {
    const { view, rollback } = this;
    this.queued = null;
    this.display(null);
    if (active.get(view) !== this) return;
    if (!this.current) {
      active.delete(view);
      return;
    }
    // Editing the document around marked text can commit the raw pinyin twice.
    // Keep projecting the user's edits until it is safe to remove the preview.
    if (!rollback.empty && view.compositionStarted) {
      this.closing = true;
      this.queued = () => this.close(keep);
      return;
    }
    active.delete(view);
    if (rollback.empty) return;
    // Replace all interim changes by a single undoable edit. Both transactions are
    // applied in one view update so no intermediate rollback reaches React or the DOM.
    const original = view.state;
    const reset = original.update({
      changes: rollback,
      selection: this.follow ? this.selection : original.selection.map(rollback),
      annotations: Transaction.addToHistory.of(false),
      userEvent: 'delete.dictate',
      filter: false,
    });
    if (!keep) {
      view.dispatch(reset);
      return;
    }
    const commit = reset.state.update({
      changes: rollback.invert(this.doc),
      selection: original.selection,
      annotations: isolateHistory.of('full'),
      userEvent: 'input.dictate.commit',
      filter: false,
    });
    view.update([reset, commit]);
  }
}

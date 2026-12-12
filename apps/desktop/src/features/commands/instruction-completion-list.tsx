/* oxlint-disable jsx-a11y/prefer-tag-over-role -- CodeMirror retains textbox focus and owns the listbox keyboard model. */
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EditorView } from '@codemirror/view';
import { acceptCompletion, type Completion, setSelectedCompletion } from '@codemirror/autocomplete';
import { HighlightedText } from '@atd/ui/components/highlighted-text';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { createPointerGate } from '@atd/ui/lib/pointer-gate';
import { typedVariable, variableRanges } from './instruction-variable-match';

export function CompletionList({
  view,
  id,
  options,
  selected,
}: {
  view: EditorView;
  id: string;
  options: readonly Completion[];
  selected: number | null;
}) {
  const { t } = useTranslation('commands');
  const selectedOption = useRef<HTMLButtonElement>(null);
  const [gate] = useState(() => createPointerGate(true));
  const pointerPicked = useRef(false);
  // The list shows only while a `{{` reference is being typed; its name is the ranked query.
  const query = typedVariable(view.state, view.state.selection.main.head)?.query ?? '';
  useLayoutEffect(() => {
    if (pointerPicked.current) {
      pointerPicked.current = false;
    } else {
      gate.lock();
      const scrollOptions = { block: 'nearest', inline: 'nearest', container: 'nearest' } as const;
      selectedOption.current?.scrollIntoView(scrollOptions);
    }
    view.requestMeasure();
  }, [gate, options, selected, view]);
  return (
    <div className="flex max-h-[inherit] min-h-0 flex-1 flex-col rounded-2xl surface-glass p-1">
      <ScrollArea
        barInset="flush"
        className="completion-scroll min-h-0 flex-1"
        viewportClassName="completion-viewport"
      >
        <div
          id={id}
          role="listbox"
          aria-label={t('variables.suggestions')}
          className="completion-options"
        >
          {options.map((option, index) => (
            <button
              key={option.label}
              ref={index === selected ? selectedOption : undefined}
              id={`${id}-${index}`}
              type="button"
              role="option"
              aria-selected={index === selected}
              tabIndex={-1}
              className="completion-option"
              title={`${option.label}${option.detail ? `\n${option.detail}` : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onPointerMove={(event) => {
                if (!gate.allowMove(event) || index === selected) return;
                pointerPicked.current = true;
                view.dispatch({ effects: setSelectedCompletion(index) });
              }}
              onClick={() => {
                view.dispatch({ effects: setSelectedCompletion(index) });
                acceptCompletion(view);
                view.focus();
              }}
            >
              <span className="cm-completionLabel">
                <HighlightedText text={option.label} ranges={variableRanges(query, option)} />
              </span>
              <span className="cm-completionDetail">{option.detail}</span>
            </button>
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}

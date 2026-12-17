import { memo, useState } from 'react';
import { commonPrefix, speechWords } from './reveal';

// A fast second delta should not shorten the first word's fade.
const Word = memo(
  function Word({ text, step }: { text: string; step: number | undefined }) {
    return step === undefined ? (
      text
    ) : (
      <span data-sd-animate="" data-voice-step={step}>
        {text}
      </span>
    );
  },
  (before, after) => before.text === after.text,
);

/** Resume previously visible captions without replaying their entrance. */
export const VoiceText = memo(function VoiceText({
  text,
  resume = false,
}: {
  text: string;
  resume?: boolean;
}) {
  const [previous, setPrevious] = useState({ text, visible: resume ? text.length : 0 });
  if (previous.text !== text) {
    setPrevious({ text, visible: commonPrefix(previous.text, text) });
    return null;
  }
  return (
    <span className="whitespace-pre-wrap">
      {Array.from(speechWords(text, previous.visible), (part) => (
        <Word key={part.from + '-' + part.text} text={part.text} step={part.step} />
      ))}
    </span>
  );
});

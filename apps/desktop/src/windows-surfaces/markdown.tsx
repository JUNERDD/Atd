import { createRoot } from 'react-dom/client';
import { Streamdown } from 'streamdown';
import { useLayoutEffect, type PropsWithChildren } from 'react';

const allowed = [
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'strong',
  'em',
  'del',
  'pre',
  'code',
  'blockquote',
  'br',
  'hr',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
];

const plain = {
  strong: ({ children }: PropsWithChildren) => <strong>{children}</strong>,
  em: ({ children }: PropsWithChildren) => <em>{children}</em>,
  pre: ({ children }: PropsWithChildren) => <pre>{children}</pre>,
  code: ({ children }: PropsWithChildren) => <code>{children}</code>,
  table: ({ children }: PropsWithChildren) => <table>{children}</table>,
};

export function Answer({ text }: { text: string }) {
  return (
    <Streamdown
      mode="streaming"
      animated={false}
      allowedElements={allowed}
      unwrapDisallowed
      skipHtml
      controls={false}
      rehypePlugins={[]}
      components={plain}
    >
      {text}
    </Streamdown>
  );
}

function PaintedAnswer({
  text,
  generation,
  host,
}: {
  text: string;
  generation: number;
  host: HTMLElement;
}) {
  useLayoutEffect(() => {
    host.dispatchEvent(new CustomEvent('answer-painted', { detail: generation }));
  }, [text, generation, host]);
  return <Answer text={text} />;
}

const host = document.getElementById('answer');
if (host) {
  const root = createRoot(host);
  host.addEventListener('render-answer', (event) => {
    const payload = (event as CustomEvent<{ text: unknown; generation: unknown }>).detail;
    if (typeof payload?.text === 'string' && typeof payload.generation === 'number')
      root.render(
        <PaintedAnswer text={payload.text} generation={payload.generation} host={host} />,
      );
  });
  host.dataset.ready = 'true';
}

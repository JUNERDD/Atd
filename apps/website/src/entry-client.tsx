import '@fontsource-variable/doto/wght.css';
import './styles/index.css';
import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { loadDoc } from 'virtual:atd-docs';
import { App } from './app';
import { docSlugOf, langFromDocument, pageFromDocument } from './i18n/routes';
import { readInitialStars } from './lib/github-stars';
import { initPressFeedback } from './lib/press-feedback';

const container = document.getElementById('root');
if (!container) throw new Error('The page template has no #root element.');

const page = pageFromDocument();
const docSlug = docSlugOf(page);
// A doc's body is a chunk of its own; the prerendered markup holds it, so hydration waits for it.
const doc = docSlug === null ? undefined : await loadDoc(docSlug);
const app = (
  <StrictMode>
    <App lang={langFromDocument()} page={page} initialStars={readInitialStars()} doc={doc} />
  </StrictMode>
);
// Built pages arrive prerendered and hydrate; the dev server serves an empty template.
if (container.firstElementChild) hydrateRoot(container, app);
else createRoot(container).render(app);

initPressFeedback();

import { createElement } from 'react';
import { createRoot } from 'react-dom/client';

const container = document.getElementById('root');
if (!container) throw new Error('Missing application root');

createRoot(container).render(
  createElement('main', null, createElement('h1', null, 'WPR Drafting')),
);

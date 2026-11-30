import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// The font sheet starts as media="print" so a slow Google Fonts request cannot
// block first paint. Switch it on from this external module, which keeps the
// production CSP free of inline event handlers (script-src 'self').
document.getElementById('google-fonts')?.setAttribute('media', 'all');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

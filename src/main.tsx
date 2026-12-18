import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ToastProvider } from './components/Toast';
import { SessionProvider } from './lib/session';
import './styles/globals.css';
import './styles/base.css';
import './styles/components.css';
import './styles/pages.css';
import './styles/workbench.css';
import './styles/upgrade.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <SessionProvider>
          <App />
        </SessionProvider>
      </ToastProvider>
    </BrowserRouter>
  </StrictMode>
);

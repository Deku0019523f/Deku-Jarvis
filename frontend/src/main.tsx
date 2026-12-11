import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// PWA : le service worker n'est enregistré qu'en contexte sécurisé (HTTPS ou localhost)
if ('serviceWorker' in navigator && window.isSecureContext && !window.jarvisDesktop) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* certificat non approuvé : pas de mode hors ligne */ });
  });
}

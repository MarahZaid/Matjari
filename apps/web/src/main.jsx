import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/wght.css'
import '@fontsource-variable/bricolage-grotesque/wght.css'
import './styles/tokens.css'
import './styles/base.css'
import './styles/shop.css'
import './styles/home.css'
import './styles/motion.css'
import './styles/workspace.css'
import App from './App.jsx'
import { watchPresses } from './services/press.js'

watchPresses();

// A tab left open during a deployment may ask for a file that no longer exists. Reload once to get the new version.
window.addEventListener('vite:preloadError', event => {
  try {
    if (Date.now() - Number(sessionStorage.getItem('matjari-reloaded') || 0) < 30000) return;
    sessionStorage.setItem('matjari-reloaded', String(Date.now()));
  } catch { return; }
  event.preventDefault();
  window.location.reload();
});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

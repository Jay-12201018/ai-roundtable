import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { isMacPlatform } from './theme/useTheme';
import './styles.css';

if (isMacPlatform()) {
  document.documentElement.dataset.platform = 'mac';
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

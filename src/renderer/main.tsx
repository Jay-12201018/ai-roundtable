import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { applyInitialAppearance } from './theme/useTheme';
import './styles.css';

applyInitialAppearance();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { installMock } from './mock/browserMock';

// Install mock API when running in browser (not Electron)
if (!(window as any).sshBridge) {
  installMock();
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

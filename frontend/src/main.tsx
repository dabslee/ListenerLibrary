import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import 'bootstrap/dist/css/bootstrap.min.css';
import '@fortawesome/fontawesome-free/css/all.min.css';
import './styles/style.css';
import './styles/themes.css';
import './styles/look.css';
import './styles/reader.css';
import './styles/reader-panels.css';
import './lib/look';
import App from './App';
import { AuthProvider } from './auth/AuthContext';
import { AppModalsProvider } from './components/AppModals';
import { AppErrorBoundary } from './components/ErrorBoundary';
import { ToastProvider } from './components/Toasts';
import { FriendsProvider } from './friends/FriendsContext';
import { registerServiceWorker } from './offline';
import { PlayerProvider } from './player/PlayerProvider';
import { SharedSessionsProvider } from './sessions/SharedSessionsProvider';

registerServiceWorker();

// Provider order: the player sits above the router's pages (so playback
// survives navigation) but inside the router (so it can link/navigate) and
// auth (so it knows whose state to sync).
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <BrowserRouter>
        <ToastProvider>
          <AuthProvider>
            <PlayerProvider>
              <FriendsProvider>
                <SharedSessionsProvider>
                  <AppModalsProvider>
                    <App />
                  </AppModalsProvider>
                </SharedSessionsProvider>
              </FriendsProvider>
            </PlayerProvider>
          </AuthProvider>
        </ToastProvider>
      </BrowserRouter>
    </AppErrorBoundary>
  </StrictMode>,
);

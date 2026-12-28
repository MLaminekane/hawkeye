import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { ComparePage } from './pages/compare';
import { LogPage } from './pages/log';
import { SecurityPage } from './pages/security';
import { SessionsPage } from './pages/sessions';
import { SettingsPage } from './pages/settings';
import { Loading } from './components/ui';
import './index.css';

// It carries the chart library, which the other pages do not need.
const SessionDetailPage = lazy(async () => ({
  default: (await import('./pages/session-detail')).SessionDetailPage,
}));

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<SecurityPage />} />
            <Route path="/log" element={<LogPage />} />
            <Route path="/sessions" element={<SessionsPage />} />
            <Route
              path="/session/:id"
              element={
                <Suspense fallback={<Loading />}>
                  <SessionDetailPage />
                </Suspense>
              }
            />
            <Route path="/compare" element={<ComparePage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  </React.StrictMode>,
);

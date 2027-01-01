import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { ActivityPage } from './pages/activity';
import { AgentsPage } from './pages/agents';
import { ApprovalsPage } from './pages/approvals';
import { AppsPage } from './pages/apps';
import { ComparePage } from './pages/compare';
import { HomePage } from './pages/home';
import { IntrusionPage } from './pages/intrusion';
import { JournalPage } from './pages/journal';
import { PackagesPage } from './pages/packages';
import { PolicyPage } from './pages/policy';
import { ProjectsPage } from './pages/projects';
import { SentinelPage } from './pages/sentinel';
import { SessionsPage } from './pages/sessions';
import { SettingsPage } from './pages/settings';
import { Loading } from './components/ui';
import './index.css';

// It carries the chart library, which the other pages do not need.
const SessionDetailPage = lazy(async () => ({
  default: (await import('./pages/session-detail')).SessionDetailPage,
}));

function OldLog() {
  return <Navigate to={`/activity${useLocation().search}`} replace />;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<HomePage />} />
            <Route path="/approvals" element={<ApprovalsPage />} />
            <Route path="/activity" element={<ActivityPage />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/policy" element={<PolicyPage />} />
            <Route path="/journal" element={<JournalPage />} />
            <Route path="/apps" element={<AppsPage />} />
            <Route path="/sentinel" element={<SentinelPage />} />
            <Route path="/intrusion" element={<IntrusionPage />} />
            {/* The address written in the alerts of older versions. */}
            <Route path="/log" element={<OldLog />} />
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
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/packages" element={<PackagesPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  </React.StrictMode>,
);

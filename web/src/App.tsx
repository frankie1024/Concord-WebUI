import React, { Suspense, lazy } from 'react';
import { Layout } from './components/Layout';
import { LoginGate } from './components/LoginGate';
import { ToastContainer } from './components/Toast';
import { DashboardPage } from './pages/Dashboard';
import { AppProvider, useApp } from './store/appStore';
import type { NavPage } from './types';

const loadProxies = () => import('./pages/Proxies').then((m) => ({ default: m.ProxiesPage }));
const loadProfiles = () => import('./pages/Profiles').then((m) => ({ default: m.ProfilesPage }));
const loadConnections = () =>
  import('./pages/Connections').then((m) => ({ default: m.ConnectionsPage }));
const loadRules = () => import('./pages/Rules').then((m) => ({ default: m.RulesPage }));
const loadDns = () => import('./pages/DnsQuery').then((m) => ({ default: m.DnsQueryPage }));
const loadLogs = () => import('./pages/Logs').then((m) => ({ default: m.LogsPage }));
const loadSettings = () => import('./pages/Settings').then((m) => ({ default: m.SettingsPage }));

const ProxiesPage = lazy(loadProxies);
const ProfilesPage = lazy(loadProfiles);
const ConnectionsPage = lazy(loadConnections);
const RulesPage = lazy(loadRules);
const DnsQueryPage = lazy(loadDns);
const LogsPage = lazy(loadLogs);
const SettingsPage = lazy(loadSettings);

const prefetched = new Set<NavPage>();
export function prefetchNavPage(page: NavPage): void {
  if (prefetched.has(page)) return;
  prefetched.add(page);
  switch (page) {
    case 'proxies':
      void loadProxies();
      break;
    case 'profiles':
      void loadProfiles();
      break;
    case 'connections':
      void loadConnections();
      break;
    case 'rules':
      void loadRules();
      break;
    case 'dns':
      void loadDns();
      break;
    case 'logs':
      void loadLogs();
      break;
    case 'settings':
      void loadSettings();
      break;
    default:
      break;
  }
}

const PageFallback: React.FC = () => (
  <div className="md-card p-8 text-center text-xs text-[var(--md-text-muted)]">加载页面中...</div>
);

const PageRouter: React.FC = () => {
  const { page } = useApp();

  if (page === 'dashboard') {
    return <DashboardPage />;
  }

  return (
    <Suspense fallback={<PageFallback />}>
      {page === 'proxies' ? (
        <ProxiesPage />
      ) : page === 'profiles' ? (
        <ProfilesPage />
      ) : page === 'connections' ? (
        <ConnectionsPage />
      ) : page === 'rules' ? (
        <RulesPage />
      ) : page === 'dns' ? (
        <DnsQueryPage />
      ) : page === 'logs' ? (
        <LogsPage />
      ) : page === 'settings' ? (
        <SettingsPage />
      ) : (
        <DashboardPage />
      )}
    </Suspense>
  );
};

const AppShell: React.FC = () => {
  const { authPending, authLocked } = useApp();
  if (authPending) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--md-bg)] text-xs text-[var(--md-text-muted)]">
        正在检查访问权限...
      </div>
    );
  }
  if (authLocked) {
    return <LoginGate />;
  }
  return (
    <Layout>
      <PageRouter />
    </Layout>
  );
};

export const App: React.FC = () => {
  return (
    <AppProvider>
      <AppShell />
      <ToastContainer />
    </AppProvider>
  );
};

export default App;

import React from 'react';
import { Layout } from './components/Layout';
import { ToastContainer } from './components/Toast';
import { ConnectionsPage } from './pages/Connections';
import { DashboardPage } from './pages/Dashboard';
import { DnsQueryPage } from './pages/DnsQuery';
import { LogsPage } from './pages/Logs';
import { ProfilesPage } from './pages/Profiles';
import { ProxiesPage } from './pages/Proxies';
import { RulesPage } from './pages/Rules';
import { SettingsPage } from './pages/Settings';
import { AppProvider, useApp } from './store/appStore';

const PageRouter: React.FC = () => {
  const { page } = useApp();

  switch (page) {
    case 'dashboard':
      return <DashboardPage />;
    case 'proxies':
      return <ProxiesPage />;
    case 'profiles':
      return <ProfilesPage />;
    case 'connections':
      return <ConnectionsPage />;
    case 'rules':
      return <RulesPage />;
    case 'dns':
      return <DnsQueryPage />;
    case 'logs':
      return <LogsPage />;
    case 'settings':
      return <SettingsPage />;
    default:
      return <DashboardPage />;
  }
};

export const App: React.FC = () => {
  return (
    <AppProvider>
      <Layout>
        <PageRouter />
      </Layout>
      <ToastContainer />
    </AppProvider>
  );
};

export default App;

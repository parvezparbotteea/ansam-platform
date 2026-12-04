import { Container } from '@mantine/core';
import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { setLanguage } from './i18n';
import { Layout } from './Layout';
import { ChangePasswordPage, LoginPage, MfaPage, SetupPage } from './pages/auth';
import { CustomerDetailPage, CustomersPage, OperatorAuditPage } from './pages/operator';
import { PropertyDetailPage } from './pages/property';
import { RegisterPage, ResidentApp } from './pages/resident';
import { AuditPage, DashboardPage, EmailLogPage, PropertiesPage, SettingsPage, StaffPage } from './pages/tenant';
import { AlertsPage } from './pages/governance';
import { PageLoader, useMe } from './ui';

export function App() {
  const { data: me, isLoading } = useMe();
  const location = useLocation();

  useEffect(() => {
    if (me?.user.locale && !localStorage.getItem('lang')) setLanguage(me.user.locale);
  }, [me?.user.locale]);

  // The invitation page works whether or not someone is signed in on this browser.
  if (location.pathname === '/register') return <RegisterPage />;
  if (location.pathname === '/setup') return <SetupPage />;
  if (isLoading) return <PageLoader />;

  if (!me) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }
  if (me.stage === 'mfa_setup' || me.stage === 'mfa_verify') return <MfaPage stage={me.stage} />;
  if (me.stage === 'change_password') return <ChangePasswordPage forced />;

  // Residents: their own portal only.
  if (me.role === 'resident') {
    return (
      <Routes>
        <Route path="/r/*" element={<ResidentApp me={me} />} />
        <Route path="/account/password" element={<Container size="xs" py="xl"><ChangePasswordPage /></Container>} />
        <Route path="*" element={<Navigate to="/r" replace />} />
      </Routes>
    );
  }

  const home = me.tenantId ? '/app' : me.user.isOperator ? '/operator' : '/no-access';

  return (
    <Routes>
      <Route element={<Layout me={me} />}>
        {me.user.isOperator && (
          <>
            <Route path="/operator" element={<CustomersPage />} />
            <Route path="/operator/customers/:id" element={<CustomerDetailPage />} />
            <Route path="/operator/audit" element={<OperatorAuditPage />} />
          </>
        )}
        {me.tenantId && (
          <>
            <Route path="/app" element={<DashboardPage me={me} />} />
            <Route path="/app/properties" element={<PropertiesPage me={me} />} />
            <Route path="/app/properties/:id" element={<PropertyDetailPage me={me} />} />
            <Route path="/app/alerts" element={<AlertsPage />} />
            {me.role === 'manager_admin' && (
              <>
                <Route path="/app/staff" element={<StaffPage />} />
                <Route path="/app/emails" element={<EmailLogPage />} />
                <Route path="/app/audit" element={<AuditPage />} />
                <Route path="/app/settings" element={<SettingsPage />} />
              </>
            )}
          </>
        )}
        <Route path="/account/password" element={<ChangePasswordPage />} />
        <Route path="/no-access" element={<NoAccess />} />
        <Route path="*" element={<Navigate to={home} replace />} />
      </Route>
    </Routes>
  );
}

function NoAccess() {
  return <p>Your login is not linked to any active property manager. Contact your administrator.</p>;
}

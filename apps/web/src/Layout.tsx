import { AppShell, Burger, Group, Menu, NavLink, SegmentedControl, Select, Stack, Text, Title, UnstyledButton } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { NavLink as RouterLink, Outlet, useLocation, useNavigate } from 'react-router';
import { api, type Me } from './api';
import { setLanguage } from './i18n';
import { useNotify } from './ui';

export function Layout({ me }: { me: Me }) {
  const { t, i18n } = useTranslation();
  const [opened, { toggle, close }] = useDisclosure();
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const notify = useNotify();
  const inOperator = location.pathname.startsWith('/operator');

  const links: { to: string; label: string }[] = inOperator
    ? [
        { to: '/operator', label: t('nav.customers') },
        { to: '/operator/audit', label: t('nav.operatorAudit') },
      ]
    : [
        { to: '/app', label: t('nav.dashboard') },
        { to: '/app/properties', label: t('nav.properties') },
        { to: '/app/alerts', label: t('nav.alerts') },
        ...(me.role === 'manager_admin'
          ? [
              { to: '/app/staff', label: t('nav.staff') },
              { to: '/app/emails', label: t('nav.emails') },
              { to: '/app/audit', label: t('nav.audit') },
              { to: '/app/settings', label: t('nav.settings') },
            ]
          : []),
      ];

  // "Workspace" switcher: the Digital Breez console and/or each property manager the user belongs to.
  const workspaces = [
    ...(me.user.isOperator ? [{ value: 'operator', label: t('nav.operator') }] : []),
    ...me.memberships.map((m) => ({ value: m.tenantId, label: m.tenantName })),
  ];
  const currentWorkspace = inOperator ? 'operator' : me.tenantId ?? 'operator';

  async function switchWorkspace(value: string | null) {
    if (!value || value === currentWorkspace) return;
    try {
      if (value === 'operator') {
        navigate('/operator');
      } else {
        await api.post('/api/auth/tenant', { tenantId: value });
        await qc.invalidateQueries();
        navigate('/app');
      }
    } catch (e) {
      notify.error(e);
    }
  }

  async function signOut() {
    await api.post('/api/auth/logout');
    qc.clear();
    window.location.href = '/login';
  }

  async function changeLang(lang: string) {
    setLanguage(lang as 'en' | 'fr');
    await api.patch('/api/auth/profile', { locale: lang }).catch(() => undefined);
  }

  return (
    <AppShell header={{ height: 60 }} navbar={{ width: 240, breakpoint: 'sm', collapsed: { mobile: !opened } }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" />
            <Title order={3} c="teal.8">{t('app.name')}</Title>
            {workspaces.length > 1 ? (
              <Select size="xs" w={240} data={workspaces} value={currentWorkspace} onChange={switchWorkspace}
                allowDeselect={false} aria-label={t('nav.switchTo')} visibleFrom="xs" />
            ) : (
              <Text size="sm" c="dimmed" visibleFrom="xs">{workspaces[0]?.label}</Text>
            )}
          </Group>
          <Group gap="sm" wrap="nowrap">
            <SegmentedControl size="xs" value={i18n.language.startsWith('fr') ? 'fr' : 'en'} onChange={changeLang}
              data={[{ value: 'en', label: 'EN' }, { value: 'fr', label: 'FR' }]} />
            <Menu position="bottom-end">
              <Menu.Target>
                <UnstyledButton>
                  <Text size="sm" fw={500}>{me.user.fullName}</Text>
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>{me.user.email}</Menu.Label>
                <Menu.Item onClick={() => navigate('/account/password')}>{t('common.changePassword')}</Menu.Item>
                <Menu.Item color="red" onClick={signOut}>{t('common.signOut')}</Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p="sm">
        <Stack gap={4}>
          {workspaces.length > 1 && (
            <Select hiddenFrom="xs" mb="sm" data={workspaces} value={currentWorkspace} onChange={switchWorkspace} allowDeselect={false} />
          )}
          {links.map((l) => (
            <NavLink key={l.to} component={RouterLink} to={l.to} end label={l.label} onClick={close}
              active={location.pathname === l.to || (l.to !== '/app' && l.to !== '/operator' && location.pathname.startsWith(l.to))} />
          ))}
        </Stack>
      </AppShell.Navbar>
      <AppShell.Main>
        <Outlet />
      </AppShell.Main>
    </AppShell>
  );
}

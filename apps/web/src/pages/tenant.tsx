import { Alert, Anchor, Badge, Button, Card, Group, Menu, Modal, MultiSelect, NumberInput, Select, SimpleGrid, Stack, Switch, Table, Text, TextInput, Title } from '@mantine/core';
import { Link } from 'react-router';
import { useForm } from '@mantine/form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, formatDate, formatRs, type Me, type Role } from '../api';
import { ErrorAlert, PageLoader, StatusBadge, TempPasswordModal, useNotify, type AccessResult } from '../ui';
import { AuditTable, type AuditRow } from './operator';
import { AlertsBanner } from './governance';

interface Account {
  id: string; name: string; brn: string | null; vatNumber: string | null; email: string | null; phone: string | null;
  address: string | null; staffLimit: number; staffCount: number; modules: string[];
}
interface Property { id: string; name: string; code: string; address: string | null; status: string; created_at: string; units_count: number; buildings_count: number }

const useAccount = () => useQuery({ queryKey: ['account'], queryFn: () => api.get<Account>('/api/t/account') });
const useProperties = () => useQuery({ queryKey: ['properties'], queryFn: () => api.get<Property[]>('/api/t/properties') });

interface DashRow {
  id: string; name: string; code: string; accounts: number; calledYtdCents: number; collectedYtdCents: number; collectionRate: number | null;
  balanceCents: number; overdueCents: number; pending_payments: number; open_incidents: number; new_incidents: number; residents: number; registered: number;
  arrearsPct: number; arrearsLevel: 'ok' | 'warning' | 'critical'; oppositionsDue: number; nextOppositionDeadline: string | null;
}

export function DashboardPage({ me }: { me: Me }) {
  const { t } = useTranslation();
  const account = useAccount();
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<{ year: number; properties: DashRow[] }>('/api/t/dashboard') });
  const rows = q.data?.properties ?? [];
  const sum = (k: keyof DashRow) => rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  const called = sum('calledYtdCents');
  const collected = sum('collectedYtdCents');
  const tile = (label: string, value: string | number, color?: string) => (
    <Card withBorder>
      <Text size="xs" c="dimmed" tt="uppercase">{label}</Text>
      <Text size="xl" fw={700} c={color}>{value}</Text>
    </Card>
  );
  return (
    <Stack>
      <div>
        <Title order={2}>{t('tenant.welcome', { name: me.user.fullName })}</Title>
        <Text c="dimmed">{account.data?.name}</Text>
      </div>
      <AlertsBanner />
      {q.isLoading ? <PageLoader /> : (
        <>
          <SimpleGrid cols={{ base: 2, md: 5 }}>
            {tile(t('dashboard.called', { year: q.data?.year }), formatRs(called))}
            {tile(t('dashboard.collected'), `${formatRs(collected)}${called ? ` · ${Math.round((collected / called) * 100)}%` : ''}`)}
            {tile(t('dashboard.overdue'), formatRs(sum('overdueCents')), sum('overdueCents') > 0 ? 'orange.8' : undefined)}
            {tile(t('dashboard.toConfirm'), sum('pending_payments'), sum('pending_payments') > 0 ? 'blue' : undefined)}
            {tile(t('dashboard.openIncidents'), sum('open_incidents'), sum('new_incidents') > 0 ? 'red' : undefined)}
          </SimpleGrid>
          {rows.filter((r) => r.arrearsLevel !== 'ok' || r.oppositionsDue > 0).map((r) => (
            <Stack key={`alert-${r.id}`} gap={6}>
              {r.arrearsLevel !== 'ok' && (
                <Alert color={r.arrearsLevel === 'critical' ? 'red' : 'orange'} variant="light" title={`${r.name} — ${t(`recovery.alert.${r.arrearsLevel}`, { pct: r.arrearsPct.toFixed(1) })}`}>
                  <Anchor component={Link} to={`/app/properties/${r.id}?tab=arrears`} size="sm">{t('dashboard.openArrears')}</Anchor>
                </Alert>
              )}
              {r.oppositionsDue > 0 && (
                <Alert color="orange" variant="light" title={`${r.name} — ${t('dashboard.oppositions', { n: r.oppositionsDue, date: r.nextOppositionDeadline?.split('-').reverse().join('/') ?? '' })}`}>
                  <Anchor component={Link} to={`/app/properties/${r.id}?tab=accounts`} size="sm">{t('dashboard.openEtats')}</Anchor>
                </Alert>
              )}
            </Stack>
          ))}
          <Card withBorder>
            <Table.ScrollContainer minWidth={820}>
              <Table fz="sm" striped highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{t('nav.properties')}</Table.Th><Table.Th ta="right">{t('dashboard.called', { year: q.data?.year })}</Table.Th><Table.Th ta="right">{t('dashboard.collected')}</Table.Th>
                    <Table.Th ta="right">{t('dashboard.overdue')}</Table.Th><Table.Th ta="right">{t('dashboard.toConfirm')}</Table.Th><Table.Th ta="right">{t('dashboard.openIncidents')}</Table.Th><Table.Th ta="right">{t('dashboard.registered')}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {rows.length === 0 && <Table.Tr><Table.Td colSpan={7}><Text c="dimmed" size="sm">{t('common.none')}</Text></Table.Td></Table.Tr>}
                  {rows.map((r) => (
                    <Table.Tr key={r.id}>
                      <Table.Td><Anchor component={Link} to={`/app/properties/${r.id}`}>{r.name}</Anchor></Table.Td>
                      <Table.Td ta="right">{formatRs(r.calledYtdCents)}</Table.Td>
                      <Table.Td ta="right">{formatRs(r.collectedYtdCents)}{r.collectionRate !== null && <Text span size="xs" c="dimmed"> · {r.collectionRate}%</Text>}</Table.Td>
                      <Table.Td ta="right" c={r.overdueCents > 0 ? 'orange.8' : undefined}>{formatRs(r.overdueCents)}{r.arrearsPct > 0 && <Text span size="xs" c={r.arrearsLevel === 'critical' ? 'red' : 'dimmed'}> · {r.arrearsPct}%</Text>}</Table.Td>
                      <Table.Td ta="right">{r.pending_payments ? <Anchor component={Link} to={`/app/properties/${r.id}?tab=payments`}>{r.pending_payments}</Anchor> : 0}</Table.Td>
                      <Table.Td ta="right">{r.open_incidents ? <Anchor component={Link} to={`/app/properties/${r.id}?tab=incidents`} c={r.new_incidents ? 'red' : undefined}>{r.open_incidents}{r.new_incidents ? ` (${r.new_incidents} ${t('dashboard.new')})` : ''}</Anchor> : 0}</Table.Td>
                      <Table.Td ta="right">{r.registered} / {r.residents}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          </Card>
        </>
      )}
    </Stack>
  );
}

export function PropertiesPage({ me }: { me: Me }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useProperties();
  const [open, setOpen] = useState(false);
  const canEdit = me.role === 'manager_admin' || me.role === 'property_officer';
  const form = useForm({ initialValues: { name: '', code: '', address: '', generalKeyTotal: 10000 as number | '' } });
  const create = useMutation({
    mutationFn: (v: typeof form.values) => api.post('/api/t/properties', v),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['properties'] }); form.reset(); setOpen(false); },
  });

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2}>{t('nav.properties')}</Title>
        {canEdit && <Button onClick={() => setOpen(true)}>{t('tenant.newProperty')}</Button>}
      </Group>
      {q.isLoading ? <PageLoader /> : <ErrorAlert error={q.error} />}
      {q.data && (
        <Table.ScrollContainer minWidth={500}>
          <Table striped>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('tenant.code')}</Table.Th><Table.Th>{t('common.name')}</Table.Th><Table.Th>{t('common.address')}</Table.Th>
                <Table.Th ta="right">{t('property.buildings')}</Table.Th><Table.Th ta="right">{t('property.units')}</Table.Th><Table.Th>{t('common.status')}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {q.data.length === 0 && <Table.Tr><Table.Td colSpan={6}><Text c="dimmed">{t('common.none')}</Text></Table.Td></Table.Tr>}
              {q.data.map((p) => (
                <Table.Tr key={p.id}>
                  <Table.Td ff="monospace">{p.code}</Table.Td>
                  <Table.Td><Anchor component={Link} to={`/app/properties/${p.id}`}>{p.name}</Anchor></Table.Td>
                  <Table.Td>{p.address ?? '—'}</Table.Td>
                  <Table.Td ta="right">{p.buildings_count}</Table.Td><Table.Td ta="right">{p.units_count}</Table.Td>
                  <Table.Td><StatusBadge status={p.status} /></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      <Modal opened={open} onClose={() => setOpen(false)} title={t('tenant.newProperty')}>
        <form onSubmit={form.onSubmit((v) => create.mutate(v))}>
          <Stack>
            <ErrorAlert error={create.error} />
            <TextInput label={t('common.name')} required {...form.getInputProps('name')} />
            <TextInput label={t('tenant.code')} description={t('tenant.codeHelp')} required {...form.getInputProps('code')} />
            <TextInput label={t('common.address')} {...form.getInputProps('address')} />
            <NumberInput label={t('property.generalTotal')} description={t('property.declaredTotalHelp')} min={1} allowDecimal={false} required {...form.getInputProps('generalKeyTotal')} />
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
              <Button type="submit" loading={create.isPending}>{t('common.create')}</Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </Stack>
  );
}

interface StaffRow {
  id: string; role: Role; status: string; email: string; full_name: string; last_login_at: string | null; totp_enabled: boolean;
  all_properties: boolean; property_ids: string[];
}

function PropertyAccessModal({ staff, onClose }: { staff: StaffRow; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const props = useProperties();
  const [all, setAll] = useState(staff.all_properties);
  const [ids, setIds] = useState<string[]>(staff.property_ids);
  const save = useMutation({
    mutationFn: () => api.put(`/api/t/staff/${staff.id}/properties`, { allProperties: all, propertyIds: ids }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['staff'] }); onClose(); },
  });
  return (
    <Modal opened onClose={onClose} title={`${t('staffAccess.title')} — ${staff.full_name}`}>
      <Stack>
        <ErrorAlert error={save.error} />
        <Switch label={t('staffAccess.all')} checked={all} disabled={staff.role === 'manager_admin'} onChange={(e) => setAll(e.currentTarget.checked)} />
        {!all && (
          <MultiSelect label={t('staffAccess.only')} searchable data={(props.data ?? []).map((p) => ({ value: p.id, label: `${p.code} — ${p.name}` }))}
            value={ids} onChange={setIds} />
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>{t('common.save')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
const STAFF_ROLES: Role[] = ['manager_admin', 'property_officer', 'accountant', 'read_only'];

export function StaffPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const account = useAccount();
  const q = useQuery({ queryKey: ['staff'], queryFn: () => api.get<StaffRow[]>('/api/t/staff') });
  const [open, setOpen] = useState(false);
  const [temp, setTemp] = useState<AccessResult | null>(null);
  const [access, setAccess] = useState<StaffRow | null>(null);
  const form = useForm({ initialValues: { fullName: '', email: '', role: 'property_officer' as Role } });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['staff'] }); void qc.invalidateQueries({ queryKey: ['account'] }); };

  const add = useMutation({
    mutationFn: (v: typeof form.values) => api.post<{ setupLink: string | null }>('/api/t/staff', v),
    onSuccess: (r) => { setTemp({ email: form.values.email, setupLink: r.setupLink }); form.reset(); setOpen(false); refresh(); },
  });
  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string; role?: Role; status?: string }) => api.patch(`/api/t/staff/${id}`, body),
    onSuccess: () => { notify.ok(t('common.saved')); refresh(); },
    onError: notify.error,
  });
  const reset = useMutation({
    mutationFn: (s: StaffRow) => api.post<{ setupLink: string }>(`/api/t/staff/${s.id}/reset-access`).then((r) => ({ email: s.email, setupLink: r.setupLink })),
    onSuccess: (r) => setTemp(r),
    onError: notify.error,
  });

  return (
    <Stack>
      <Group justify="space-between">
        <div>
          <Title order={2}>{t('nav.staff')}</Title>
          {account.data && <Text size="sm" c="dimmed">{t('tenant.staffLimitInfo', { count: account.data.staffCount, limit: account.data.staffLimit })}</Text>}
        </div>
        <Button onClick={() => setOpen(true)}>{t('tenant.addStaff')}</Button>
      </Group>
      {q.isLoading ? <PageLoader /> : <ErrorAlert error={q.error} />}
      {q.data && (
        <Table.ScrollContainer minWidth={700}>
          <Table striped>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('common.name')}</Table.Th><Table.Th>{t('common.role')}</Table.Th><Table.Th>{t('nav.properties')}</Table.Th><Table.Th>{t('common.status')}</Table.Th>
                <Table.Th>{t('operator.lastLogin')}</Table.Th><Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {q.data.map((s) => (
                <Table.Tr key={s.id}>
                  <Table.Td><Text size="sm">{s.full_name}</Text><Text size="xs" c="dimmed">{s.email}</Text></Table.Td>
                  <Table.Td>
                    <Select size="xs" w={200} allowDeselect={false} value={s.role}
                      data={STAFF_ROLES.map((r) => ({ value: r, label: t(`roles.${r}`) }))}
                      onChange={(v) => v && v !== s.role && update.mutate({ id: s.id, role: v as Role })} />
                  </Table.Td>
                  <Table.Td>{s.all_properties ? t('staffAccess.allShort') : t('staffAccess.count', { count: s.property_ids.length })}</Table.Td>
                  <Table.Td><StatusBadge status={s.status} /></Table.Td>
                  <Table.Td>{formatDate(s.last_login_at)}</Table.Td>
                  <Table.Td ta="right">
                    <Menu position="bottom-end">
                      <Menu.Target><Button size="xs" variant="default">{t('common.actions')}</Button></Menu.Target>
                      <Menu.Dropdown>
                        {s.status === 'active'
                          ? <Menu.Item color="orange" onClick={() => update.mutate({ id: s.id, status: 'disabled' })}>{t('tenant.disable')}</Menu.Item>
                          : <Menu.Item onClick={() => update.mutate({ id: s.id, status: 'active' })}>{t('tenant.enable')}</Menu.Item>}
                        <Menu.Item onClick={() => setAccess(s)}>{t('staffAccess.title')}</Menu.Item>
                        <Menu.Item onClick={() => { if (confirm(`${t('operator.resetAccess')}: ${s.email}?`)) reset.mutate(s); }}>{t('operator.resetAccess')}</Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      <Modal opened={open} onClose={() => setOpen(false)} title={t('tenant.addStaff')}>
        <form onSubmit={form.onSubmit((v) => add.mutate(v))}>
          <Stack>
            <ErrorAlert error={add.error} />
            <TextInput label={t('common.name')} required {...form.getInputProps('fullName')} />
            <TextInput label={t('common.email')} type="email" required {...form.getInputProps('email')} />
            <Select label={t('common.role')} allowDeselect={false} data={STAFF_ROLES.map((r) => ({ value: r, label: t(`roles.${r}`) }))} {...form.getInputProps('role')} />
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
              <Button type="submit" loading={add.isPending}>{t('common.create')}</Button>
            </Group>
          </Stack>
        </form>
      </Modal>
      <TempPasswordModal value={temp} onClose={() => setTemp(null)} />
      {access && <PropertyAccessModal staff={access} onClose={() => setAccess(null)} />}
    </Stack>
  );
}

interface EmailRow { id: string; to_email: string; subject: string; kind: string; status: string; attempts: number; last_error: string | null; created_at: string; sent_at: string | null }

export function EmailLogPage() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['emails'], queryFn: () => api.get<EmailRow[]>('/api/t/emails'), refetchInterval: 15_000 });
  const color: Record<string, string> = { sent: 'teal', pending: 'blue', sending: 'blue', failed: 'red', skipped: 'orange' };
  return (
    <Stack>
      <Title order={2}>{t('nav.emails')}</Title>
      <Text size="sm" c="dimmed">{t('emails.help')}</Text>
      {q.isLoading ? <PageLoader /> : <ErrorAlert error={q.error} />}
      <Table.ScrollContainer minWidth={700}>
        <Table striped fz="sm">
          <Table.Thead>
            <Table.Tr><Table.Th>{t('tenant.when')}</Table.Th><Table.Th>{t('emails.to')}</Table.Th><Table.Th>{t('emails.subject')}</Table.Th><Table.Th>{t('common.status')}</Table.Th></Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {(q.data ?? []).length === 0 && <Table.Tr><Table.Td colSpan={4}><Text c="dimmed" size="sm">{t('common.none')}</Text></Table.Td></Table.Tr>}
            {(q.data ?? []).map((e) => (
              <Table.Tr key={e.id}>
                <Table.Td>{formatDate(e.sent_at ?? e.created_at)}</Table.Td>
                <Table.Td>{e.to_email}</Table.Td>
                <Table.Td>{e.subject}</Table.Td>
                <Table.Td><Badge color={color[e.status] ?? 'gray'} variant="light" title={e.last_error ?? undefined}>{t(`emails.status.${e.status}`)}</Badge></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Stack>
  );
}

export function AuditPage() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['audit'], queryFn: () => api.get<AuditRow[]>('/api/t/audit') });
  return (
    <Stack>
      <Title order={2}>{t('nav.audit')}</Title>
      {q.isLoading ? <PageLoader /> : <ErrorAlert error={q.error} />}
      {q.data && <AuditTable rows={q.data} />}
    </Stack>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const account = useAccount();
  const form = useForm({ initialValues: { name: '', brn: '', vatNumber: '', email: '', phone: '', address: '' } });
  useEffect(() => {
    const a = account.data;
    if (a) form.setValues({ name: a.name, brn: a.brn ?? '', vatNumber: a.vatNumber ?? '', email: a.email ?? '', phone: a.phone ?? '', address: a.address ?? '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.data]);
  const save = useMutation({
    mutationFn: (v: typeof form.values) => api.patch('/api/t/account', v),
    onSuccess: () => { notify.ok(t('common.saved')); void qc.invalidateQueries({ queryKey: ['account'] }); void qc.invalidateQueries({ queryKey: ['me'] }); },
    onError: notify.error,
  });
  if (account.isLoading) return <PageLoader />;
  return (
    <Card withBorder maw={640}>
      <Title order={3} mb="md">{t('nav.settings')}</Title>
      <form onSubmit={form.onSubmit((v) => save.mutate(v))}>
        <Stack>
          <TextInput label={t('operator.company')} required {...form.getInputProps('name')} />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label={t('operator.brn')} {...form.getInputProps('brn')} />
            <TextInput label={t('operator.vat')} {...form.getInputProps('vatNumber')} />
            <TextInput label={t('common.email')} {...form.getInputProps('email')} />
            <TextInput label={t('common.phone')} {...form.getInputProps('phone')} />
          </SimpleGrid>
          <TextInput label={t('common.address')} {...form.getInputProps('address')} />
          <Group justify="flex-end"><Button type="submit" loading={save.isPending}>{t('common.save')}</Button></Group>
        </Stack>
      </form>
    </Card>
  );
}

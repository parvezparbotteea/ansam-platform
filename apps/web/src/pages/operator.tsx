import { Anchor, Badge, Button, Card, Code, Group, Modal, NumberInput, SimpleGrid, Stack, Switch, Table, Text, TextInput, Title } from '@mantine/core';
import { useForm } from '@mantine/form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { api, formatDate, formatRs } from '../api';
import { ErrorAlert, PageLoader, StatusBadge, TempPasswordModal, useNotify, type AccessResult } from '../ui';

interface TenantRow {
  id: string; name: string; brn: string | null; email: string | null; status: string; staffLimit: number;
  propertiesCount: number; staffCount: number; unitsCount: number; monthlyFeeCents: number; createdAt: string;
}

export function CustomersPage() {
  const { t } = useTranslation();
  const list = useQuery({ queryKey: ['op-tenants'], queryFn: () => api.get<TenantRow[]>('/api/operator/tenants') });
  const [creating, setCreating] = useState(false);
  const [temp, setTemp] = useState<AccessResult | null>(null);
  const demoEnabled = useQuery({ queryKey: ['op-demo'], queryFn: () => api.get<{ enabled: boolean }>('/api/operator/demo') });
  const [demoOpen, setDemoOpen] = useState(false);

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2}>{t('operator.customers')}</Title>
        <Group>
          {demoEnabled.data?.enabled && <Button variant="light" onClick={() => setDemoOpen(true)}>{t('demo.button')}</Button>}
          <Button onClick={() => setCreating(true)}>{t('operator.newCustomer')}</Button>
        </Group>
      </Group>
      {demoOpen && <DemoModal onClose={() => setDemoOpen(false)} />}
      {list.isLoading ? <PageLoader /> : <ErrorAlert error={list.error} />}
      {list.data && (
        <Table.ScrollContainer minWidth={700}>
          <Table striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('common.name')}</Table.Th>
                <Table.Th>{t('common.status')}</Table.Th>
                <Table.Th ta="right">{t('operator.properties')}</Table.Th>
                <Table.Th ta="right">{t('operator.units')}</Table.Th>
                <Table.Th ta="right">{t('operator.staff')}</Table.Th>
                <Table.Th ta="right">{t('operator.monthlyFee')}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {list.data.length === 0 && (
                <Table.Tr><Table.Td colSpan={6}><Text c="dimmed">{t('common.none')}</Text></Table.Td></Table.Tr>
              )}
              {list.data.map((r) => (
                <Table.Tr key={r.id}>
                  <Table.Td><Anchor component={Link} to={`/operator/customers/${r.id}`}>{r.name}</Anchor></Table.Td>
                  <Table.Td><StatusBadge status={r.status} /></Table.Td>
                  <Table.Td ta="right">{r.propertiesCount}</Table.Td>
                  <Table.Td ta="right">{r.unitsCount}</Table.Td>
                  <Table.Td ta="right">{r.staffCount} / {r.staffLimit}</Table.Td>
                  <Table.Td ta="right">{formatRs(r.monthlyFeeCents)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      <NewCustomerModal opened={creating} onClose={() => setCreating(false)} onCreated={(r) => setTemp(r)} />
      <TempPasswordModal value={temp} onClose={() => setTemp(null)} />
    </Stack>
  );
}

interface DemoResult { tenantId: string; adminEmail: string; adminTemporaryPassword: string | null; residentEmail: string; residentPassword: string }

function DemoModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const create = useMutation({
    mutationFn: () => api.post<DemoResult>('/api/operator/demo', { adminEmail: email, adminName: 'Demo Manager' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['op-tenants'] }),
  });
  const r = create.data;
  return (
    <Modal opened onClose={onClose} title={t('demo.title')} size="lg">
      {!r ? (
        <Stack>
          <Text size="sm">{t('demo.intro')}</Text>
          <ErrorAlert error={create.error} />
          <TextInput label={t('demo.adminEmail')} description={t('demo.adminEmailHelp')} type="email" value={email} onChange={(e) => setEmail(e.currentTarget.value)} />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
            <Button loading={create.isPending} disabled={!email.includes('@')} onClick={() => create.mutate()}>{t('demo.create')}</Button>
          </Group>
          {create.isPending && <Text size="xs" c="dimmed">{t('demo.wait')}</Text>}
        </Stack>
      ) : (
        <Stack>
          <Text size="sm">{t('demo.ready')}</Text>
          <Card withBorder>
            <Text fw={600}>{t('demo.manager')}</Text>
            <Text size="sm">{r.adminEmail}</Text>
            {r.adminTemporaryPassword ? <Code block>{r.adminTemporaryPassword}</Code> : <Text size="sm" c="dimmed">{t('operator.existingUser')}</Text>}
            <Text size="xs" c="dimmed">{t('demo.managerHelp')}</Text>
          </Card>
          <Card withBorder>
            <Text fw={600}>{t('demo.resident')}</Text>
            <Text size="sm">{r.residentEmail}</Text>
            <Code block>{r.residentPassword}</Code>
            <Text size="xs" c="dimmed">{t('demo.residentHelp')}</Text>
          </Card>
          <Text size="xs" c="orange">{t('demo.copyNow')}</Text>
          <Group justify="flex-end"><Button onClick={onClose}>{t('common.close')}</Button></Group>
        </Stack>
      )}
    </Modal>
  );
}

function NewCustomerModal({ opened, onClose, onCreated }: { opened: boolean; onClose: () => void; onCreated: (r: AccessResult) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const form = useForm({
    initialValues: { name: '', brn: '', vatNumber: '', email: '', phone: '', address: '', staffLimit: 15, adminName: '', adminEmail: '' },
  });
  const create = useMutation({
    mutationFn: (v: typeof form.values) => api.post<{ id: string; setupLink: string | null; adminEmail: string }>('/api/operator/tenants', v),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['op-tenants'] });
      form.reset();
      onClose();
      onCreated({ email: r.adminEmail, setupLink: r.setupLink });
    },
  });
  return (
    <Modal opened={opened} onClose={onClose} title={t('operator.newCustomer')} size="lg">
      <form onSubmit={form.onSubmit((v) => create.mutate(v))}>
        <Stack>
          <ErrorAlert error={create.error} />
          <TextInput label={t('operator.company')} required {...form.getInputProps('name')} />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label={t('operator.brn')} {...form.getInputProps('brn')} />
            <TextInput label={t('operator.vat')} {...form.getInputProps('vatNumber')} />
            <TextInput label={t('common.email')} type="email" {...form.getInputProps('email')} />
            <TextInput label={t('common.phone')} {...form.getInputProps('phone')} />
          </SimpleGrid>
          <TextInput label={t('common.address')} {...form.getInputProps('address')} />
          <NumberInput label={t('operator.staffLimit')} min={1} max={200} {...form.getInputProps('staffLimit')} />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label={t('operator.adminName')} required {...form.getInputProps('adminName')} />
            <TextInput label={t('operator.adminEmail')} type="email" required {...form.getInputProps('adminEmail')} />
          </SimpleGrid>
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="submit" loading={create.isPending}>{t('common.create')}</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

interface TenantDetail {
  tenant: { id: string; name: string; brn: string | null; vatNumber: string | null; email: string | null; phone: string | null; address: string | null; status: string; staffLimit: number; createdAt: string };
  modules: { code: string; phase: string; enabled: boolean }[];
  staff: { membershipId: string; userId: string; email: string; fullName: string; role: string; status: string; lastLoginAt: string | null; twoFactor: boolean }[];
  usage: { properties: number; staff: number; units: number; fee: { total: number } };
}

export function CustomerDetailPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const key = ['op-tenant', id];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<TenantDetail>(`/api/operator/tenants/${id}`) });
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [temp, setTemp] = useState<AccessResult | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch(`/api/operator/tenants/${id}`, body),
    onSuccess: () => { notify.ok(t('common.saved')); void refresh(); void qc.invalidateQueries({ queryKey: ['op-tenants'] }); setEditing(false); },
    onError: notify.error,
  });
  const toggleModule = useMutation({
    mutationFn: ({ code, enabled }: { code: string; enabled: boolean }) => api.put(`/api/operator/tenants/${id}/modules`, { modules: { [code]: enabled } }),
    onSuccess: () => void refresh(),
    onError: notify.error,
  });
  const reset = useMutation({
    mutationFn: (s: { userId: string; email: string }) => api.post<{ setupLink: string }>(`/api/operator/users/${s.userId}/reset-access`).then((r) => ({ ...r, email: s.email })),
    onSuccess: (r) => { setTemp({ email: r.email, setupLink: r.setupLink }); void refresh(); },
    onError: notify.error,
  });

  if (q.isLoading) return <PageLoader />;
  if (!q.data) return <ErrorAlert error={q.error} />;
  const { tenant, modules, staff, usage } = q.data;

  return (
    <Stack>
      <Anchor component={Link} to="/operator" size="sm">← {t('common.back')}</Anchor>
      <Group justify="space-between">
        <Group>
          <Title order={2}>{tenant.name}</Title>
          <StatusBadge status={tenant.status} />
        </Group>
        <Group>
          <Button variant="default" onClick={() => setEditing(true)}>{t('common.edit')}</Button>
          {tenant.status === 'active'
            ? <Button color="orange" variant="light" onClick={() => patch.mutate({ status: 'suspended' })}>{t('operator.suspend')}</Button>
            : <Button variant="light" onClick={() => patch.mutate({ status: 'active' })}>{t('operator.reactivate')}</Button>}
        </Group>
      </Group>

      <SimpleGrid cols={{ base: 1, sm: 4 }}>
        <Stat label={t('operator.properties')} value={usage.properties} />
        <Stat label={t('operator.units')} value={usage.units} />
        <Stat label={t('operator.staff')} value={`${usage.staff} / ${tenant.staffLimit}`} />
        <Stat label={t('operator.monthlyFee')} value={formatRs(usage.fee.total)} />
      </SimpleGrid>
      <Text size="xs" c="dimmed">{t('operator.feeNote')}</Text>

      <Card withBorder>
        <Group justify="space-between" mb="sm">
          <Title order={4}>{t('operator.admins')}</Title>
          <Button size="xs" onClick={() => setAdding(true)}>{t('operator.addAdmin')}</Button>
        </Group>
        <Table.ScrollContainer minWidth={600}>
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('common.name')}</Table.Th><Table.Th>{t('common.role')}</Table.Th>
                <Table.Th>{t('operator.twoFactor')}</Table.Th><Table.Th>{t('operator.lastLogin')}</Table.Th><Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {staff.map((s) => (
                <Table.Tr key={s.membershipId}>
                  <Table.Td><Text size="sm">{s.fullName}</Text><Text size="xs" c="dimmed">{s.email}</Text></Table.Td>
                  <Table.Td>{t(`roles.${s.role}`)} {s.status !== 'active' && <StatusBadge status={s.status} />}</Table.Td>
                  <Table.Td>{s.twoFactor ? <Badge color="teal" variant="light">✓</Badge> : <Badge color="gray" variant="light">—</Badge>}</Table.Td>
                  <Table.Td>{formatDate(s.lastLoginAt)}</Table.Td>
                  <Table.Td ta="right">
                    <Button size="xs" variant="subtle" color="orange" loading={reset.isPending}
                      onClick={() => { if (confirm(`${t('operator.resetAccess')}: ${s.email}?`)) reset.mutate({ userId: s.userId, email: s.email }); }}>
                      {t('operator.resetAccess')}
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </Card>

      <Card withBorder>
        <Title order={4} mb="sm">{t('operator.modules')}</Title>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          {modules.map((m) => (
            <Switch key={m.code} checked={m.enabled} label={`${t(`modules.${m.code}`)}`}
              description={`${t('operator.phase')} ${m.phase}`}
              onChange={(e) => toggleModule.mutate({ code: m.code, enabled: e.currentTarget.checked })} />
          ))}
        </SimpleGrid>
      </Card>

      <DeleteCustomerCard tenantId={tenant.id} name={tenant.name} />

      <EditTenantModal opened={editing} onClose={() => setEditing(false)} tenant={tenant} onSave={(v) => patch.mutate(v)} saving={patch.isPending} />
      <AddAdminModal opened={adding} onClose={() => setAdding(false)} tenantId={tenant.id}
        onAdded={(r) => { setTemp(r); void refresh(); }} />
      <TempPasswordModal value={temp} onClose={() => setTemp(null)} />
    </Stack>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <Card withBorder>
      <Text size="xs" c="dimmed" tt="uppercase">{label}</Text>
      <Text size="xl" fw={700}>{value}</Text>
    </Card>
  );
}

function EditTenantModal({ opened, onClose, tenant, onSave, saving }: {
  opened: boolean; onClose: () => void; tenant: TenantDetail['tenant']; onSave: (v: Record<string, unknown>) => void; saving: boolean;
}) {
  const { t } = useTranslation();
  const form = useForm({
    initialValues: {
      name: tenant.name, brn: tenant.brn ?? '', vatNumber: tenant.vatNumber ?? '', email: tenant.email ?? '',
      phone: tenant.phone ?? '', address: tenant.address ?? '', staffLimit: tenant.staffLimit,
    },
  });
  return (
    <Modal opened={opened} onClose={onClose} title={t('common.edit')} size="lg">
      <form onSubmit={form.onSubmit(onSave)}>
        <Stack>
          <TextInput label={t('operator.company')} required {...form.getInputProps('name')} />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label={t('operator.brn')} {...form.getInputProps('brn')} />
            <TextInput label={t('operator.vat')} {...form.getInputProps('vatNumber')} />
            <TextInput label={t('common.email')} {...form.getInputProps('email')} />
            <TextInput label={t('common.phone')} {...form.getInputProps('phone')} />
          </SimpleGrid>
          <TextInput label={t('common.address')} {...form.getInputProps('address')} />
          <NumberInput label={t('operator.staffLimit')} min={1} max={200} {...form.getInputProps('staffLimit')} />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="submit" loading={saving}>{t('common.save')}</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

function AddAdminModal({ opened, onClose, tenantId, onAdded }: { opened: boolean; onClose: () => void; tenantId: string; onAdded: (r: AccessResult) => void }) {
  const { t } = useTranslation();
  const form = useForm({ initialValues: { fullName: '', email: '' } });
  const add = useMutation({
    mutationFn: (v: typeof form.values) => api.post<{ setupLink: string | null }>(`/api/operator/tenants/${tenantId}/admins`, v),
    onSuccess: (r) => { onAdded({ email: form.values.email, setupLink: r.setupLink }); form.reset(); onClose(); },
  });
  return (
    <Modal opened={opened} onClose={onClose} title={t('operator.addAdmin')}>
      <form onSubmit={form.onSubmit((v) => add.mutate(v))}>
        <Stack>
          <ErrorAlert error={add.error} />
          <TextInput label={t('common.name')} required {...form.getInputProps('fullName')} />
          <TextInput label={t('common.email')} type="email" required {...form.getInputProps('email')} />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="submit" loading={add.isPending}>{t('common.create')}</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

export function OperatorAuditPage() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['op-audit'], queryFn: () => api.get<AuditRow[]>('/api/operator/audit') });
  return (
    <Stack>
      <Title order={2}>{t('nav.operatorAudit')}</Title>
      {q.isLoading ? <PageLoader /> : <ErrorAlert error={q.error} />}
      {q.data && <AuditTable rows={q.data} showTenant />}
    </Stack>
  );
}

export interface AuditRow { id: string; action: string; entity_type: string | null; ip: string | null; details: Record<string, unknown>; created_at: string; email: string | null; tenant_name?: string | null }

export function AuditTable({ rows, showTenant = false }: { rows: AuditRow[]; showTenant?: boolean }) {
  const { t } = useTranslation();
  return (
    <Table.ScrollContainer minWidth={700}>
      <Table striped fz="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t('tenant.when')}</Table.Th><Table.Th>{t('tenant.who')}</Table.Th>
            {showTenant && <Table.Th>{t('operator.customers')}</Table.Th>}
            <Table.Th>{t('tenant.action')}</Table.Th><Table.Th>IP</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r) => (
            <Table.Tr key={r.id}>
              <Table.Td>{formatDate(r.created_at)}</Table.Td>
              <Table.Td>{r.email ?? '—'}</Table.Td>
              {showTenant && <Table.Td>{r.tenant_name ?? '—'}</Table.Td>}
              <Table.Td><Text size="sm" ff="monospace">{r.action}</Text></Table.Td>
              <Table.Td>{r.ip ?? '—'}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

/** Danger zone: delete a property manager with all its data (test/demo data, or a manager with no financial records). */
function DeleteCustomerCard({ tenantId, name }: { tenantId: string; name: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const notify = useNotify();
  const [open, setOpen] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const del = useMutation({
    mutationFn: () => api.del<{ removedLogins: number }>(`/api/operator/tenants/${tenantId}`, { confirmName }),
    onSuccess: () => {
      notify.ok(t('operator.deleted', { name }));
      void qc.invalidateQueries({ queryKey: ['op-tenants'] });
      navigate('/operator');
    },
  });
  const matches = confirmName.trim().toLowerCase() === name.trim().toLowerCase();
  return (
    <Card withBorder style={{ borderColor: 'var(--mantine-color-red-4)' }}>
      <Group justify="space-between" wrap="nowrap">
        <div>
          <Title order={4} c="red.8">{t('operator.dangerZone')}</Title>
          <Text size="sm" c="dimmed">{t('operator.deleteHelp')}</Text>
        </div>
        <Button color="red" variant="light" onClick={() => { setConfirmName(''); del.reset(); setOpen(true); }}>{t('operator.deleteCustomer')}</Button>
      </Group>
      <Modal opened={open} onClose={() => setOpen(false)} title={t('operator.deleteCustomer')} centered>
        <Stack>
          <Text size="sm">{t('operator.deleteWarning', { name })}</Text>
          <ErrorAlert error={del.error} />
          <TextInput label={t('operator.deleteConfirmLabel', { name })} value={confirmName} onChange={(e) => setConfirmName(e.currentTarget.value)} data-autofocus />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
            <Button color="red" disabled={!matches} loading={del.isPending} onClick={() => del.mutate()}>{t('operator.deleteForever')}</Button>
          </Group>
        </Stack>
      </Modal>
    </Card>
  );
}

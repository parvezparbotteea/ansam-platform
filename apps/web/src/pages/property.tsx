import {
  Alert, Anchor, Badge, Button, Card, Checkbox, FileButton, Group, List, Modal, NumberInput, Select, SimpleGrid, Stack,
  Table, Tabs, Text, Textarea, TextInput, Title,
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, type Me } from '../api';
import { ErrorAlert, PageLoader, StatusBadge, useNotify } from '../ui';
import { AccountsTab, FinanceTab } from './finance';
import { ArrearsTab, IncidentsTab, PaymentsTab } from './operations';
import { MeetingsTab } from './meetings';
import { GovernanceTab } from './governance';
import { AnnouncementsTab, DocumentsTab, ResidentsTab } from './property-people';

export const UNIT_TYPES = ['apartment', 'villa', 'shop', 'office', 'parking', 'storage', 'plot', 'other'] as const;

interface KeyRow { id: string; code: string; name: string; declaredTotal: number; isGeneral: boolean; status: string; allocated: number; unitsCount: number; balanced: boolean }
interface PropertyDetail {
  property: {
    id: string; code: string; name: string; kind: string; address: string | null; district: string | null; status: string;
    yearStartMonth: number; bankName: string | null; bankAccountName: string | null; bankAccountNumber: string | null;
    juiceNumber: string | null; reglementReference: string | null; insuranceDetails: string | null; emergencyContacts: string | null; notes: string | null;
  };
  stats: { units: number; mainUnits: number; buildings: number; keysBalanced: boolean };
  keys: KeyRow[];
}
interface Building { id: string; name: string; floors: number | null; notes: string | null; units_count: number }
interface Unit {
  id: string; ref: string; unit_type: string; floor: string | null; area_m2: number | null; built: boolean; status: string; notes: string | null;
  building_id: string | null; building_name: string | null; attached_to_unit_id: string | null; attached_to_ref: string | null; shares: Record<string, number>;
}

export function PropertyDetailPage({ me }: { me: Me }) {
  const { id } = useParams();
  const { t } = useTranslation();
  const canEdit = me.role === 'manager_admin' || me.role === 'property_officer';
  const canFinance = canEdit || me.role === 'accountant';
  const q = useQuery({ queryKey: ['property', id], queryFn: () => api.get<PropertyDetail>(`/api/t/properties/${id}`) });
  const [params] = useSearchParams();
  const [tab, setTab] = useState<string | null>(params.get('tab') ?? 'overview');

  if (q.isLoading) return <PageLoader />;
  if (!q.data) return <ErrorAlert error={q.error} />;
  const { property, stats, keys } = q.data;
  const unbalanced = keys.filter((k) => k.status === 'active' && !k.balanced);

  return (
    <Stack>
      <Anchor component={Link} to="/app/properties" size="sm">← {t('common.back')}</Anchor>
      <Group>
        <Title order={2}>{property.name}</Title>
        <Badge variant="outline" ff="monospace">{property.code}</Badge>
        <StatusBadge status={property.status} />
        {me.role !== 'read_only' && <Button component="a" href={`/api/t/properties/${property.id}/export`} size="xs" variant="default" ml="auto">{t('property.export')}</Button>}
      </Group>
      <SimpleGrid cols={{ base: 2, sm: 4 }}>
        <Stat label={t('property.units')} value={stats.units} />
        <Stat label={t('property.billedUnits')} value={stats.mainUnits} />
        <Stat label={t('property.buildings')} value={stats.buildings} />
        <Stat label={t('property.keys')} value={keys.filter((k) => k.status === 'active').length} />
      </SimpleGrid>
      {unbalanced.length > 0 && (
        <Alert color="orange" variant="light" title={t('property.unbalancedTitle')}>
          {unbalanced.map((k) => (
            <Text size="sm" key={k.id}>{t('property.unbalancedLine', { code: k.code, allocated: k.allocated, declared: k.declaredTotal })}</Text>
          ))}
        </Alert>
      )}
      <Tabs value={tab} onChange={setTab}>
        <Tabs.List>
          <Tabs.Tab value="overview">{t('property.tabOverview')}</Tabs.Tab>
          <Tabs.Tab value="units">{t('property.tabUnits')}</Tabs.Tab>
          <Tabs.Tab value="buildings">{t('property.tabBuildings')}</Tabs.Tab>
          <Tabs.Tab value="keys">{t('property.tabKeys')}</Tabs.Tab>
          <Tabs.Tab value="finance">{t('property.tabFinance')}</Tabs.Tab>
          <Tabs.Tab value="accounts">{t('property.tabAccounts')}</Tabs.Tab>
          <Tabs.Tab value="payments">{t('property.tabPayments')}</Tabs.Tab>
          <Tabs.Tab value="arrears">{t('property.tabArrears')}</Tabs.Tab>
          <Tabs.Tab value="meetings">{t('portal.meetings')}</Tabs.Tab>
          <Tabs.Tab value="governance">{t('property.tabGovernance')}</Tabs.Tab>
          <Tabs.Tab value="incidents">{t('property.tabIncidents')}</Tabs.Tab>
          <Tabs.Tab value="residents">{t('property.tabResidents')}</Tabs.Tab>
          <Tabs.Tab value="documents">{t('property.tabDocuments')}</Tabs.Tab>
          <Tabs.Tab value="announcements">{t('property.tabAnnouncements')}</Tabs.Tab>
          {canEdit && <Tabs.Tab value="import">{t('property.tabImport')}</Tabs.Tab>}
        </Tabs.List>
        <Tabs.Panel value="finance" pt="md">{tab === 'finance' && <FinanceTab propertyId={property.id} keys={keys} canEdit={canFinance} yearStartMonth={property.yearStartMonth} />}</Tabs.Panel>
        <Tabs.Panel value="accounts" pt="md">{tab === 'accounts' && <AccountsTab propertyId={property.id} canEdit={me.role === 'manager_admin' || me.role === 'accountant'} />}</Tabs.Panel>
        <Tabs.Panel value="payments" pt="md">{tab === 'payments' && <PaymentsTab propertyId={property.id} canEdit={canFinance} />}</Tabs.Panel>
        <Tabs.Panel value="arrears" pt="md">{tab === 'arrears' && <ArrearsTab propertyId={property.id} canEdit={canFinance} role={me.role ?? ''} />}</Tabs.Panel>
        <Tabs.Panel value="meetings" pt="md">{tab === 'meetings' && <MeetingsTab propertyId={property.id} role={me.role ?? ''} />}</Tabs.Panel>
        <Tabs.Panel value="governance" pt="md">{tab === 'governance' && <GovernanceTab propertyId={property.id} role={me.role ?? ''} />}</Tabs.Panel>
        <Tabs.Panel value="incidents" pt="md">{tab === 'incidents' && <IncidentsTab propertyId={property.id} canEdit={canEdit} />}</Tabs.Panel>
        <Tabs.Panel value="residents" pt="md">{tab === 'residents' && <ResidentsTab propertyId={property.id} canEdit={canEdit} />}</Tabs.Panel>
        <Tabs.Panel value="documents" pt="md">{tab === 'documents' && <DocumentsTab propertyId={property.id} canEdit={canEdit} />}</Tabs.Panel>
        <Tabs.Panel value="announcements" pt="md">{tab === 'announcements' && <AnnouncementsTab propertyId={property.id} canEdit={canEdit} />}</Tabs.Panel>
        <Tabs.Panel value="overview" pt="md"><OverviewTab detail={q.data} canEdit={canEdit} /></Tabs.Panel>
        <Tabs.Panel value="units" pt="md">{tab === 'units' && <UnitsTab propertyId={property.id} keys={keys} canEdit={canEdit} />}</Tabs.Panel>
        <Tabs.Panel value="buildings" pt="md">{tab === 'buildings' && <BuildingsTab propertyId={property.id} canEdit={canEdit} />}</Tabs.Panel>
        <Tabs.Panel value="keys" pt="md">{tab === 'keys' && <KeysTab propertyId={property.id} keys={keys} canEdit={canEdit} />}</Tabs.Panel>
        {canEdit && <Tabs.Panel value="import" pt="md">{tab === 'import' && <ImportTab propertyId={property.id} onDone={() => setTab('units')} />}</Tabs.Panel>}
      </Tabs>
    </Stack>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <Card withBorder padding="sm">
      <Text size="xs" c="dimmed" tt="uppercase">{label}</Text>
      <Text size="lg" fw={700}>{value}</Text>
    </Card>
  );
}

function useInvalidateProperty(propertyId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['property', propertyId] });
    void qc.invalidateQueries({ queryKey: ['units', propertyId] });
    void qc.invalidateQueries({ queryKey: ['buildings', propertyId] });
    void qc.invalidateQueries({ queryKey: ['properties'] });
  };
}

// ------------------------------------------------------------------ overview / property file
function OverviewTab({ detail, canEdit }: { detail: PropertyDetail; canEdit: boolean }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const refresh = useInvalidateProperty(detail.property.id);
  const p = detail.property;
  const form = useForm({
    initialValues: {
      name: p.name, kind: p.kind, address: p.address ?? '', district: p.district ?? '', yearStartMonth: p.yearStartMonth,
      bankName: p.bankName ?? '', bankAccountName: p.bankAccountName ?? '', bankAccountNumber: p.bankAccountNumber ?? '',
      juiceNumber: p.juiceNumber ?? '', reglementReference: p.reglementReference ?? '', insuranceDetails: p.insuranceDetails ?? '',
      emergencyContacts: p.emergencyContacts ?? '', notes: p.notes ?? '',
    },
  });
  const save = useMutation({
    mutationFn: (v: typeof form.values) => api.patch(`/api/t/properties/${p.id}`, v),
    onSuccess: () => { notify.ok(t('common.saved')); refresh(); },
    onError: notify.error,
  });
  const months = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: new Date(2026, i, 1).toLocaleString(undefined, { month: 'long' }) }));

  return (
    <form onSubmit={form.onSubmit((v) => save.mutate(v))}>
      <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
        <Stack maw={820}>
          <Card withBorder>
            <Title order={5} mb="sm">{t('property.identity')}</Title>
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <TextInput label={t('common.name')} required {...form.getInputProps('name')} />
              <Select label={t('property.kind')} allowDeselect={false} data={['copropriete', 'association_fonciere', 'single_owner'].map((k) => ({ value: k, label: t(`property.kinds.${k}`) }))} {...form.getInputProps('kind')} />
              <TextInput label={t('common.address')} {...form.getInputProps('address')} />
              <TextInput label={t('property.district')} {...form.getInputProps('district')} />
              <Select label={t('property.yearStart')} allowDeselect={false} data={months}
                value={String(form.values.yearStartMonth)} onChange={(v) => form.setFieldValue('yearStartMonth', Number(v))} />
            </SimpleGrid>
          </Card>
          <Card withBorder>
            <Title order={5}>{t('property.bank')}</Title>
            <Text size="xs" c="dimmed" mb="sm">{t('property.bankHelp')}</Text>
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <TextInput label={t('property.bankName')} {...form.getInputProps('bankName')} />
              <TextInput label={t('property.bankAccountName')} {...form.getInputProps('bankAccountName')} />
              <TextInput label={t('property.bankAccountNumber')} {...form.getInputProps('bankAccountNumber')} />
              <TextInput label={t('property.juiceNumber')} {...form.getInputProps('juiceNumber')} />
            </SimpleGrid>
          </Card>
          <Card withBorder>
            <Title order={5} mb="sm">{t('property.siteFile')}</Title>
            <Stack>
              <TextInput label={t('property.reglement')} {...form.getInputProps('reglementReference')} />
              <Textarea label={t('property.insurance')} autosize minRows={2} {...form.getInputProps('insuranceDetails')} />
              <Textarea label={t('property.emergency')} autosize minRows={2} {...form.getInputProps('emergencyContacts')} />
              <Textarea label={t('property.notes')} autosize minRows={2} {...form.getInputProps('notes')} />
            </Stack>
          </Card>
          {canEdit && <Group justify="flex-end"><Button type="submit" loading={save.isPending}>{t('common.save')}</Button></Group>}
        </Stack>
      </fieldset>
    </form>
  );
}

// ------------------------------------------------------------------ units
function UnitsTab({ propertyId, keys, canEdit }: { propertyId: string; keys: KeyRow[]; canEdit: boolean }) {
  const { t } = useTranslation();
  const units = useQuery({ queryKey: ['units', propertyId], queryFn: () => api.get<Unit[]>(`/api/t/properties/${propertyId}/units`) });
  const buildings = useQuery({ queryKey: ['buildings', propertyId], queryFn: () => api.get<Building[]>(`/api/t/properties/${propertyId}/buildings`) });
  const [editing, setEditing] = useState<Unit | 'new' | null>(null);
  const [search, setSearch] = useState('');
  const [buildingFilter, setBuildingFilter] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const activeKeys = keys.filter((k) => k.status === 'active');

  const rows = useMemo(() => (units.data ?? []).filter((u) =>
    (showArchived || u.status === 'active')
    && (!buildingFilter || u.building_id === buildingFilter)
    && (!search || u.ref.toLowerCase().includes(search.toLowerCase()))), [units.data, search, buildingFilter, showArchived]);

  if (units.isLoading) return <PageLoader />;
  return (
    <Stack>
      <Group justify="space-between">
        <Group>
          <TextInput placeholder={t('property.searchUnit')} value={search} onChange={(e) => setSearch(e.currentTarget.value)} w={180} />
          {(buildings.data?.length ?? 0) > 0 && (
            <Select placeholder={t('property.allBuildings')} clearable w={180} value={buildingFilter} onChange={setBuildingFilter}
              data={(buildings.data ?? []).map((b) => ({ value: b.id, label: b.name }))} />
          )}
          <Checkbox label={t('property.showArchived')} checked={showArchived} onChange={(e) => setShowArchived(e.currentTarget.checked)} />
        </Group>
        {canEdit && <Button onClick={() => setEditing('new')}>{t('property.newUnit')}</Button>}
      </Group>
      <ErrorAlert error={units.error} />
      <Table.ScrollContainer minWidth={700}>
        <Table striped highlightOnHover fz="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('property.unitRef')}</Table.Th><Table.Th>{t('property.building')}</Table.Th><Table.Th>{t('property.type')}</Table.Th>
              <Table.Th>{t('property.floor')}</Table.Th><Table.Th ta="right">m²</Table.Th><Table.Th>{t('property.attachedTo')}</Table.Th>
              {activeKeys.map((k) => <Table.Th key={k.id} ta="right" title={k.name}>{k.code}</Table.Th>)}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.length === 0 && <Table.Tr><Table.Td colSpan={6 + activeKeys.length}><Text c="dimmed" size="sm">{t('property.noUnits')}</Text></Table.Td></Table.Tr>}
            {rows.map((u) => (
              <Table.Tr key={u.id} style={{ cursor: canEdit ? 'pointer' : undefined, opacity: u.status === 'archived' ? 0.5 : 1 }}
                onClick={() => canEdit && setEditing(u)}>
                <Table.Td fw={500}>{u.ref}</Table.Td>
                <Table.Td>{u.building_name ?? '—'}</Table.Td>
                <Table.Td>{t(`unitTypes.${u.unit_type}`)}{!u.built && ` (${t('property.unbuilt')})`}</Table.Td>
                <Table.Td>{u.floor ?? '—'}</Table.Td>
                <Table.Td ta="right">{u.area_m2 ?? '—'}</Table.Td>
                <Table.Td>{u.attached_to_ref ?? '—'}</Table.Td>
                {activeKeys.map((k) => <Table.Td key={k.id} ta="right">{u.shares[k.id] ?? ''}</Table.Td>)}
              </Table.Tr>
            ))}
          </Table.Tbody>
          <Table.Tfoot>
            <Table.Tr>
              <Table.Th colSpan={6}>{t('property.totalVsDeclared')}</Table.Th>
              {activeKeys.map((k) => (
                <Table.Th key={k.id} ta="right" c={k.balanced ? 'teal' : 'orange'}>{k.allocated} / {k.declaredTotal}</Table.Th>
              ))}
            </Table.Tr>
          </Table.Tfoot>
        </Table>
      </Table.ScrollContainer>
      {editing && (
        <UnitModal propertyId={propertyId} unit={editing === 'new' ? null : editing} keys={activeKeys}
          buildings={buildings.data ?? []} units={units.data ?? []} onClose={() => setEditing(null)} />
      )}
    </Stack>
  );
}

function UnitModal({ propertyId, unit, keys, buildings, units, onClose }: {
  propertyId: string; unit: Unit | null; keys: KeyRow[]; buildings: Building[]; units: Unit[]; onClose: () => void;
}) {
  const { t } = useTranslation();
  const notify = useNotify();
  const refresh = useInvalidateProperty(propertyId);
  const form = useForm({
    initialValues: {
      ref: unit?.ref ?? '', unitType: unit?.unit_type ?? 'apartment', buildingId: unit?.building_id ?? null as string | null,
      floor: unit?.floor ?? '', areaM2: unit?.area_m2 ?? ('' as number | ''), built: unit?.built ?? true,
      attachedToUnitId: unit?.attached_to_unit_id ?? null as string | null, notes: unit?.notes ?? '',
      shares: Object.fromEntries(keys.map((k) => [k.id, unit?.shares[k.id] ?? ('' as number | '')])) as Record<string, number | ''>,
    },
  });
  const save = useMutation({
    mutationFn: (v: typeof form.values) => {
      const body = {
        ...v, areaM2: v.areaM2 === '' ? null : v.areaM2,
        shares: Object.fromEntries(Object.entries(v.shares).map(([k, n]) => [k, n === '' ? null : n])),
      };
      return unit ? api.patch(`/api/t/properties/${propertyId}/units/${unit.id}`, body) : api.post(`/api/t/properties/${propertyId}/units`, body);
    },
    onSuccess: () => { notify.ok(t('common.saved')); refresh(); onClose(); },
  });
  const archive = useMutation({
    mutationFn: (status: string) => api.patch(`/api/t/properties/${propertyId}/units/${unit!.id}`, { status }),
    onSuccess: () => { refresh(); onClose(); },
    onError: notify.error,
  });
  const parents = units.filter((u) => u.id !== unit?.id && !u.attached_to_unit_id && u.status === 'active');

  return (
    <Modal opened onClose={onClose} title={unit ? `${t('property.unit')} ${unit.ref}` : t('property.newUnit')} size="lg">
      <form onSubmit={form.onSubmit((v) => save.mutate(v))}>
        <Stack>
          <ErrorAlert error={save.error} />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label={t('property.unitRef')} required {...form.getInputProps('ref')} />
            <Select label={t('property.type')} allowDeselect={false} data={UNIT_TYPES.map((u) => ({ value: u, label: t(`unitTypes.${u}`) }))} {...form.getInputProps('unitType')} />
            <Select label={t('property.building')} clearable data={buildings.map((b) => ({ value: b.id, label: b.name }))} {...form.getInputProps('buildingId')} />
            <TextInput label={t('property.floor')} {...form.getInputProps('floor')} />
            <NumberInput label={t('property.area')} min={0} decimalScale={2} {...form.getInputProps('areaM2')} />
            <Select label={t('property.attachedTo')} description={t('property.attachedHelp')} clearable searchable
              data={parents.map((u) => ({ value: u.id, label: u.ref }))} {...form.getInputProps('attachedToUnitId')} />
          </SimpleGrid>
          <Checkbox label={t('property.built')} {...form.getInputProps('built', { type: 'checkbox' })} />
          {keys.length > 0 && (
            <Card withBorder padding="sm">
              <Text size="sm" fw={600} mb="xs">{t('property.tantiemes')}</Text>
              <SimpleGrid cols={{ base: 2, sm: 3 }}>
                {keys.map((k) => (
                  <NumberInput key={k.id} label={`${k.code} — ${k.name}`} min={0} allowDecimal={false} {...form.getInputProps(`shares.${k.id}`)} />
                ))}
              </SimpleGrid>
            </Card>
          )}
          <Textarea label={t('property.notes')} autosize minRows={2} {...form.getInputProps('notes')} />
          <Group justify="space-between">
            {unit ? (
              unit.status === 'active'
                ? <Button variant="subtle" color="orange" onClick={() => archive.mutate('archived')}>{t('property.archive')}</Button>
                : <Button variant="subtle" onClick={() => archive.mutate('active')}>{t('property.restore')}</Button>
            ) : <span />}
            <Group>
              <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
              <Button type="submit" loading={save.isPending}>{t('common.save')}</Button>
            </Group>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ buildings
function BuildingsTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const refresh = useInvalidateProperty(propertyId);
  const q = useQuery({ queryKey: ['buildings', propertyId], queryFn: () => api.get<Building[]>(`/api/t/properties/${propertyId}/buildings`) });
  const [editing, setEditing] = useState<Building | 'new' | null>(null);
  const form = useForm({ initialValues: { name: '', floors: '' as number | '', notes: '' } });
  useEffect(() => {
    if (editing && editing !== 'new') form.setValues({ name: editing.name, floors: editing.floors ?? '', notes: editing.notes ?? '' });
    else form.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  const save = useMutation({
    mutationFn: (v: typeof form.values) => {
      const body = { ...v, floors: v.floors === '' ? null : v.floors };
      return editing && editing !== 'new'
        ? api.patch(`/api/t/properties/${propertyId}/buildings/${editing.id}`, body)
        : api.post(`/api/t/properties/${propertyId}/buildings`, body);
    },
    onSuccess: () => { refresh(); setEditing(null); },
  });
  const remove = useMutation({
    mutationFn: (b: Building) => api.del(`/api/t/properties/${propertyId}/buildings/${b.id}`),
    onSuccess: () => { refresh(); setEditing(null); },
    onError: notify.error,
  });

  if (q.isLoading) return <PageLoader />;
  return (
    <Stack maw={720}>
      <Group justify="space-between">
        <Text size="sm" c="dimmed">{t('property.buildingsHelp')}</Text>
        {canEdit && <Button onClick={() => setEditing('new')}>{t('property.newBuilding')}</Button>}
      </Group>
      <Table striped>
        <Table.Thead><Table.Tr><Table.Th>{t('common.name')}</Table.Th><Table.Th ta="right">{t('property.floors')}</Table.Th><Table.Th ta="right">{t('property.units')}</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>
          {(q.data ?? []).length === 0 && <Table.Tr><Table.Td colSpan={3}><Text c="dimmed" size="sm">{t('common.none')}</Text></Table.Td></Table.Tr>}
          {(q.data ?? []).map((b) => (
            <Table.Tr key={b.id} style={{ cursor: canEdit ? 'pointer' : undefined }} onClick={() => canEdit && setEditing(b)}>
              <Table.Td>{b.name}</Table.Td><Table.Td ta="right">{b.floors ?? '—'}</Table.Td><Table.Td ta="right">{b.units_count}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Modal opened={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? t('property.newBuilding') : t('common.edit')}>
        <form onSubmit={form.onSubmit((v) => save.mutate(v))}>
          <Stack>
            <ErrorAlert error={save.error} />
            <TextInput label={t('common.name')} required {...form.getInputProps('name')} />
            <NumberInput label={t('property.floors')} min={0} max={200} allowDecimal={false} {...form.getInputProps('floors')} />
            <Textarea label={t('property.notes')} {...form.getInputProps('notes')} />
            <Group justify="space-between">
              {editing && editing !== 'new' && editing.units_count === 0
                ? <Button variant="subtle" color="red" onClick={() => remove.mutate(editing)}>{t('property.delete')}</Button> : <span />}
              <Group>
                <Button variant="default" onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
                <Button type="submit" loading={save.isPending}>{t('common.save')}</Button>
              </Group>
            </Group>
          </Stack>
        </form>
      </Modal>
    </Stack>
  );
}

// ------------------------------------------------------------------ apportionment keys
function KeysTab({ propertyId, keys, canEdit }: { propertyId: string; keys: KeyRow[]; canEdit: boolean }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const refresh = useInvalidateProperty(propertyId);
  const [editing, setEditing] = useState<KeyRow | 'new' | null>(null);
  const [sharesOf, setSharesOf] = useState<KeyRow | null>(null);
  const form = useForm({ initialValues: { code: '', name: '', declaredTotal: 1000 as number | '' } });
  useEffect(() => {
    if (editing && editing !== 'new') form.setValues({ code: editing.code, name: editing.name, declaredTotal: editing.declaredTotal });
    else form.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  const save = useMutation({
    mutationFn: (v: typeof form.values) => editing && editing !== 'new'
      ? api.patch(`/api/t/properties/${propertyId}/keys/${editing.id}`, { name: v.name, declaredTotal: v.declaredTotal })
      : api.post(`/api/t/properties/${propertyId}/keys`, v),
    onSuccess: () => { refresh(); setEditing(null); },
  });
  const setStatus = useMutation({
    mutationFn: ({ k, status }: { k: KeyRow; status: string }) => api.patch(`/api/t/properties/${propertyId}/keys/${k.id}`, { status }),
    onSuccess: () => { refresh(); setEditing(null); },
    onError: notify.error,
  });

  return (
    <Stack maw={860}>
      <Group justify="space-between">
        <Text size="sm" c="dimmed">{t('property.keysHelp')}</Text>
        {canEdit && <Button onClick={() => setEditing('new')}>{t('property.newKey')}</Button>}
      </Group>
      <Table striped>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t('property.keyCode')}</Table.Th><Table.Th>{t('common.name')}</Table.Th><Table.Th ta="right">{t('property.units')}</Table.Th>
            <Table.Th ta="right">{t('property.allocated')}</Table.Th><Table.Th ta="right">{t('property.declaredTotal')}</Table.Th><Table.Th>{t('common.status')}</Table.Th><Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {keys.map((k) => (
            <Table.Tr key={k.id} style={{ cursor: canEdit ? 'pointer' : undefined, opacity: k.status === 'archived' ? 0.5 : 1 }} onClick={() => canEdit && setEditing(k)}>
              <Table.Td ff="monospace">{k.code}{k.isGeneral && <Badge ml="xs" size="xs">{t('property.general')}</Badge>}</Table.Td>
              <Table.Td>{k.name}</Table.Td>
              <Table.Td ta="right">{k.unitsCount}</Table.Td>
              <Table.Td ta="right">{k.allocated}</Table.Td>
              <Table.Td ta="right">{k.declaredTotal}</Table.Td>
              <Table.Td>
                {k.status === 'archived' ? <StatusBadge status="archived" />
                  : k.balanced ? <Badge color="teal" variant="light">{t('property.balanced')}</Badge>
                    : <Badge color="orange" variant="light">{t('property.gap', { gap: k.declaredTotal - k.allocated })}</Badge>}
              </Table.Td>
              <Table.Td ta="right">
                {canEdit && k.status === 'active' && (
                  <Button size="xs" variant="light" onClick={(e) => { e.stopPropagation(); setSharesOf(k); }}>{t('keys.editShares')}</Button>
                )}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      {sharesOf && <KeySharesModal propertyId={propertyId} keyRow={sharesOf} general={keys.find((k) => k.isGeneral) ?? null} onClose={() => setSharesOf(null)} onSaved={() => { refresh(); setSharesOf(null); }} />}
      <Modal opened={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? t('property.newKey') : t('common.edit')}>
        <form onSubmit={form.onSubmit((v) => save.mutate(v))}>
          <Stack>
            <ErrorAlert error={save.error} />
            <TextInput label={t('property.keyCode')} description={t('property.keyCodeHelp')} required disabled={editing !== 'new'} {...form.getInputProps('code')} />
            <TextInput label={t('common.name')} required {...form.getInputProps('name')} />
            <NumberInput label={t('property.declaredTotal')} description={t('property.declaredTotalHelp')} min={1} allowDecimal={false} required {...form.getInputProps('declaredTotal')} />
            <Group justify="space-between">
              {editing && editing !== 'new' && !editing.isGeneral ? (
                editing.status === 'active'
                  ? <Button variant="subtle" color="orange" onClick={() => setStatus.mutate({ k: editing, status: 'archived' })}>{t('property.archive')}</Button>
                  : <Button variant="subtle" onClick={() => setStatus.mutate({ k: editing, status: 'active' })}>{t('property.restore')}</Button>
              ) : <span />}
              <Group>
                <Button variant="default" onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
                <Button type="submit" loading={save.isPending}>{t('common.save')}</Button>
              </Group>
            </Group>
          </Stack>
        </form>
      </Modal>
    </Stack>
  );
}

/** All the shares of one key in one screen, with quick fills (a building's units, a type of unit). */
function KeySharesModal({ propertyId, keyRow, general, onClose, onSaved }: { propertyId: string; keyRow: KeyRow; general: KeyRow | null; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation();
  const units = useQuery({ queryKey: ['units', propertyId], queryFn: () => api.get<Unit[]>(`/api/t/properties/${propertyId}/units`) });
  const buildings = useQuery({ queryKey: ['buildings', propertyId], queryFn: () => api.get<Building[]>(`/api/t/properties/${propertyId}/buildings`) });
  const [values, setValues] = useState<Record<string, number | ''>>({});
  const [building, setBuilding] = useState<string | null>(null);
  const [unitType, setUnitType] = useState<string | null>(null);
  const [setTotal, setSetTotal] = useState(true);
  const active = useMemo(() => (units.data ?? []).filter((u) => u.status === 'active'), [units.data]);
  useEffect(() => {
    if (units.data) setValues(Object.fromEntries(active.map((u) => [u.id, u.shares[keyRow.id] ?? ''])));
  }, [units.data, active, keyRow.id]);
  const inScope = (u: Unit) => (!building || u.building_id === building) && (!unitType || u.unit_type === unitType);
  const fill = (f: (u: Unit) => number | '') => setValues((v) => ({ ...v, ...Object.fromEntries(active.filter(inScope).map((u) => [u.id, f(u)])) }));
  const total = Object.values(values).reduce<number>((s, x) => s + (typeof x === 'number' ? x : 0), 0);
  const save = useMutation({
    mutationFn: () => api.put(`/api/t/properties/${propertyId}/keys/${keyRow.id}/shares`, {
      shares: Object.fromEntries(Object.entries(values).filter(([, x]) => typeof x === 'number' && x > 0)),
      ...(setTotal && total > 0 ? { declaredTotal: total } : {}),
    }),
    onSuccess: onSaved,
  });
  const declared = setTotal && total > 0 ? total : keyRow.declaredTotal;
  return (
    <Modal opened onClose={onClose} size="xl" title={t('keys.sharesTitle', { code: keyRow.code, name: keyRow.name })}>
      {units.isLoading ? <PageLoader /> : (
        <Stack>
          <Text size="sm" c="dimmed">{t('keys.sharesHelp')}</Text>
          <Card withBorder p="sm">
            <Group align="end" gap="xs">
              <Select size="xs" label={t('keys.scopeBuilding')} placeholder={t('keys.all')} clearable value={building} onChange={setBuilding}
                data={(buildings.data ?? []).map((b) => ({ value: b.id, label: b.name }))} w={170} />
              <Select size="xs" label={t('keys.scopeType')} placeholder={t('keys.all')} clearable value={unitType} onChange={setUnitType}
                data={UNIT_TYPES.map((x) => ({ value: x, label: t(`unitTypes.${x}`) }))} w={150} />
              {general && general.id !== keyRow.id && <Button size="xs" variant="light" onClick={() => fill((u) => u.shares[general.id] ?? '')}>{t('keys.copyGeneral')}</Button>}
              <Button size="xs" variant="light" onClick={() => fill(() => 1)}>{t('keys.equal')}</Button>
              <Button size="xs" variant="subtle" color="gray" onClick={() => fill(() => '')}>{t('keys.clear')}</Button>
            </Group>
            <Text size="xs" c="dimmed" mt={6}>{t('keys.scopeHelp', { n: active.filter(inScope).length })}</Text>
          </Card>
          <Table striped stickyHeader style={{ maxHeight: 380 }}>
            <Table.Thead><Table.Tr><Table.Th>{t('property.unitRef')}</Table.Th><Table.Th>{t('property.building')}</Table.Th><Table.Th>{t('property.type')}</Table.Th><Table.Th ta="right">{t('keys.shares')}</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {active.map((u) => (
                <Table.Tr key={u.id} style={{ opacity: inScope(u) ? 1 : 0.55 }}>
                  <Table.Td ff="monospace">{u.ref}{u.attached_to_ref && <Text span size="xs" c="dimmed"> → {u.attached_to_ref}</Text>}</Table.Td>
                  <Table.Td>{u.building_name ?? '—'}</Table.Td>
                  <Table.Td>{t(`unitTypes.${u.unit_type}`)}</Table.Td>
                  <Table.Td ta="right"><NumberInput size="xs" w={110} ml="auto" min={0} allowDecimal={false} value={values[u.id] ?? ''} onChange={(v) => setValues((s) => ({ ...s, [u.id]: typeof v === 'number' ? v : '' }))} /></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <ErrorAlert error={save.error} />
          <Group justify="space-between">
            <Stack gap={2}>
              <Text size="sm">{t('keys.totalLine', { total, units: Object.values(values).filter((x) => typeof x === 'number' && x > 0).length })}</Text>
              <Checkbox size="xs" checked={setTotal} onChange={(e) => setSetTotal(e.currentTarget.checked)} label={t('keys.setDeclared')} />
              {!setTotal && total !== keyRow.declaredTotal && <Text size="xs" c="orange">{t('keys.notBalanced', { declared: keyRow.declaredTotal })}</Text>}
            </Stack>
            <Group>
              <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
              <Button loading={save.isPending} disabled={total === 0 && declared === keyRow.declaredTotal && keyRow.allocated === 0} onClick={() => save.mutate()}>{t('common.save')}</Button>
            </Group>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Excel import
interface ImportIssue { sheet: string; row?: number; column?: string; code: string; message: string }
interface ImportReport {
  committed: boolean; errors: ImportIssue[]; warnings: ImportIssue[];
  summary: { unitsCreated: number; unitsUpdated: number; buildingsCreated: number; keysCreated: number; keysUpdated: number; sharesSet: number };
  keyTotals: { code: string; declaredTotal: number; allocated: number; balanced: boolean }[];
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function ImportTab({ propertyId, onDone }: { propertyId: string; onDone: () => void }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const refresh = useInvalidateProperty(propertyId);
  const qc = useQueryClient();
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [openingDate, setOpeningDate] = useState(new Date().toISOString().slice(0, 10));
  const run = useMutation({
    mutationFn: (commit: boolean) => api.post<ImportReport>(`/api/t/properties/${propertyId}/import`, { fileBase64: file!.base64, commit, openingDate }),
    onSuccess: (r) => {
      setReport(r);
      if (r.committed) { notify.ok(t('import.done')); refresh(); qc.invalidateQueries({ queryKey: ['residents', propertyId] }); setFile(null); setReport(null); onDone(); }
    },
  });

  async function pick(f: File | null) {
    if (!f) return;
    setReport(null);
    const base64 = await readBase64(f);
    setFile({ name: f.name, base64 });
  }
  useEffect(() => { if (file) run.mutate(false); /* preview as soon as a file is chosen */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  return (
    <Stack maw={900}>
      <Card withBorder>
        <List type="ordered" spacing="xs" size="sm">
          <List.Item><Anchor href="/api/t/import-template" download>{t('import.step1')}</Anchor></List.Item>
          <List.Item>{t('import.step2')}</List.Item>
          <List.Item>{t('import.step3')}</List.Item>
        </List>
        <TextInput mt='sm' w={260} type='date' label={t('import.openingDate')} description={t('import.openingDateHelp')} value={openingDate} onChange={(e) => setOpeningDate(e.currentTarget.value)} />
        <Group mt="md">
          <FileButton onChange={pick} accept=".xlsx">{(props) => <Button {...props} variant="light">{t('import.choose')}</Button>}</FileButton>
          {file && <Text size="sm">{file.name}</Text>}
        </Group>
      </Card>
      <ErrorAlert error={run.error} />
      {run.isPending && <PageLoader />}
      {report && !run.isPending && (
        <Stack>
          {report.errors.length > 0 ? (
            <Alert color="red" title={t('import.errorsTitle', { count: report.errors.length })}>
              <IssueTable issues={report.errors} />
            </Alert>
          ) : (
            <Alert color="teal" title={t('import.readyTitle')}>
              {t('import.summary', report.summary)}
            </Alert>
          )}
          {report.warnings.length > 0 && (
            <Alert color="orange" title={t('import.warningsTitle', { count: report.warnings.length })}>
              <IssueTable issues={report.warnings} />
            </Alert>
          )}
          <Table withTableBorder fz="sm" maw={480}>
            <Table.Thead><Table.Tr><Table.Th>{t('property.keyCode')}</Table.Th><Table.Th ta="right">{t('property.allocated')}</Table.Th><Table.Th ta="right">{t('property.declaredTotal')}</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {report.keyTotals.map((k) => (
                <Table.Tr key={k.code}><Table.Td>{k.code}</Table.Td><Table.Td ta="right" c={k.balanced ? 'teal' : 'orange'}>{k.allocated}</Table.Td><Table.Td ta="right">{k.declaredTotal}</Table.Td></Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Group>
            <Button disabled={report.errors.length > 0} loading={run.isPending} onClick={() => run.mutate(true)}>{t('import.confirm')}</Button>
            <Button variant="default" onClick={() => { setFile(null); setReport(null); }}>{t('common.cancel')}</Button>
          </Group>
        </Stack>
      )}
    </Stack>
  );
}

function IssueTable({ issues }: { issues: ImportIssue[] }) {
  const { t } = useTranslation();
  return (
    <Table fz="xs" mt="xs">
      <Table.Thead><Table.Tr><Table.Th>{t('import.sheet')}</Table.Th><Table.Th>{t('import.row')}</Table.Th><Table.Th>{t('import.column')}</Table.Th><Table.Th>{t('import.problem')}</Table.Th></Table.Tr></Table.Thead>
      <Table.Tbody>
        {issues.slice(0, 200).map((i, n) => (
          <Table.Tr key={n}><Table.Td>{i.sheet}</Table.Td><Table.Td>{i.row ?? '—'}</Table.Td><Table.Td>{i.column ?? '—'}</Table.Td><Table.Td>{i.message}</Table.Td></Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

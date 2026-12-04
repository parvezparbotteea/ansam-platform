import {
  Alert, Anchor, Badge, Button, Card, Checkbox, FileButton, Group, Menu, Modal, SegmentedControl, Select, SimpleGrid, Stack, Switch,
  Table, Text, Textarea, TextInput,
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, formatDate } from '../api';
import { ErrorAlert, PageLoader, StatusBadge, useNotify } from '../ui';

// ------------------------------------------------------------------ residents tab
type ResidentStatus = 'no_email' | 'not_invited' | 'invited' | 'expired' | 'registered';
interface ResidentRow {
  unitId: string; ref: string; unitType: string; buildingName: string | null; attached: boolean;
  resident: null | {
    id: string; fullName: string; email: string | null; phone: string | null; relation: 'owner' | 'tenant'; ownerKind: 'individual' | 'company';
    country: string | null; language: 'en' | 'fr'; postalAddress: string | null; inviteSentAt: string | null; registeredAt: string | null; status: ResidentStatus;
  };
}

const STATUS_COLOR: Record<ResidentStatus, string> = { no_email: 'gray', not_invited: 'gray', invited: 'blue', expired: 'orange', registered: 'teal' };

export function ResidentsTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const key = ['residents', propertyId];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<ResidentRow[]>(`/api/t/properties/${propertyId}/residents`) });
  const [editing, setEditing] = useState<ResidentRow | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [hideAttached, setHideAttached] = useState(true);
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  const invite = useMutation({
    mutationFn: (body: { residentIds?: string[]; allPending?: boolean }) => api.post<{ sent: number; skipped: unknown[] }>(`/api/t/properties/${propertyId}/residents/invite`, body),
    onSuccess: (r) => { notify.ok(t('residents.invited', { count: r.sent })); setSelected([]); void refresh(); },
    onError: notify.error,
  });
  const action = useMutation({
    mutationFn: ({ rid, what }: { rid: string; what: 'revoke-access' | 'end' }) => api.post(`/api/t/properties/${propertyId}/residents/${rid}/${what}`),
    onSuccess: () => { notify.ok(t('common.saved')); void refresh(); },
    onError: notify.error,
  });

  if (q.isLoading) return <PageLoader />;
  const rows = (q.data ?? []).filter((r) => !hideAttached || !r.attached || r.resident);
  const counts = (q.data ?? []).reduce((acc, r) => { const s = r.resident?.status ?? 'none'; acc[s] = (acc[s] ?? 0) + 1; return acc; }, {} as Record<string, number>);

  return (
    <Stack>
      <Group justify="space-between">
        <Group gap="xs">
          {(['registered', 'invited', 'not_invited', 'expired', 'no_email'] as const).map((s) => (
            <Badge key={s} color={STATUS_COLOR[s]} variant="light">{t(`residents.status.${s}`)}: {counts[s] ?? 0}</Badge>
          ))}
          <Badge color="red" variant="light">{t('residents.noResident')}: {counts.none ?? 0}</Badge>
        </Group>
        {canEdit && (
          <Group>
            {selected.length > 0 && <Button variant="light" loading={invite.isPending} onClick={() => invite.mutate({ residentIds: selected })}>{t('residents.inviteSelected', { count: selected.length })}</Button>}
            <Button loading={invite.isPending} onClick={() => { if (confirm(t('residents.inviteAllConfirm'))) invite.mutate({ allPending: true }); }}>{t('residents.inviteAll')}</Button>
          </Group>
        )}
      </Group>
      <Checkbox label={t('residents.hideAttached')} checked={hideAttached} onChange={(e) => setHideAttached(e.currentTarget.checked)} />
      <ErrorAlert error={q.error} />
      <Table.ScrollContainer minWidth={760}>
        <Table striped fz="sm">
          <Table.Thead>
            <Table.Tr>
              {canEdit && <Table.Th w={30} />}
              <Table.Th>{t('property.unitRef')}</Table.Th><Table.Th>{t('residents.resident')}</Table.Th><Table.Th>{t('common.email')}</Table.Th>
              <Table.Th>{t('residents.relation')}</Table.Th><Table.Th>{t('common.status')}</Table.Th><Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((r) => {
              const res = r.resident;
              const invitable = res && res.email && res.status !== 'registered';
              return (
                <Table.Tr key={r.unitId}>
                  {canEdit && <Table.Td>{invitable && <Checkbox size="xs" checked={selected.includes(res.id)}
                    onChange={(e) => setSelected((s) => e.currentTarget.checked ? [...s, res.id] : s.filter((x) => x !== res.id))} />}</Table.Td>}
                  <Table.Td fw={500}>{r.ref}{r.buildingName && <Text span c="dimmed" size="xs"> · {r.buildingName}</Text>}</Table.Td>
                  <Table.Td>{res ? <>{res.fullName}{res.country && <Text span c="dimmed" size="xs"> · {res.country}</Text>}</> : <Text c="dimmed" size="sm">—</Text>}</Table.Td>
                  <Table.Td>{res?.email ?? '—'}</Table.Td>
                  <Table.Td>{res ? t(`residents.${res.relation}`) : ''}</Table.Td>
                  <Table.Td>
                    {res && <Badge color={STATUS_COLOR[res.status]} variant="light">{t(`residents.status.${res.status}`)}</Badge>}
                    {res?.status === 'invited' && res.inviteSentAt && <Text size="xs" c="dimmed">{formatDate(res.inviteSentAt)}</Text>}
                  </Table.Td>
                  <Table.Td ta="right">
                    {canEdit && (
                      <Menu position="bottom-end">
                        <Menu.Target><Button size="xs" variant="default">{t('common.actions')}</Button></Menu.Target>
                        <Menu.Dropdown>
                          <Menu.Item onClick={() => setEditing(r)}>{res ? t('residents.edit') : t('residents.add')}</Menu.Item>
                          {invitable && <Menu.Item onClick={() => invite.mutate({ residentIds: [res.id] })}>{res.status === 'not_invited' ? t('residents.invite') : t('residents.reinvite')}</Menu.Item>}
                          {res?.status === 'registered' && <Menu.Item color="orange" onClick={() => { if (confirm(t('residents.revokeConfirm'))) action.mutate({ rid: res.id, what: 'revoke-access' }); }}>{t('residents.revoke')}</Menu.Item>}
                          {res && <Menu.Item color="red" onClick={() => { if (confirm(t('residents.endConfirm', { name: res.fullName }))) action.mutate({ rid: res.id, what: 'end' }); }}>{t('residents.end')}</Menu.Item>}
                        </Menu.Dropdown>
                      </Menu>
                    )}
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {editing && <ResidentModal propertyId={propertyId} row={editing} onClose={() => setEditing(null)} onSaved={() => { void refresh(); setEditing(null); }} />}
    </Stack>
  );
}

function ResidentModal({ propertyId, row, onClose, onSaved }: { propertyId: string; row: ResidentRow; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation();
  const r = row.resident;
  const form = useForm({
    initialValues: {
      fullName: r?.fullName ?? '', email: r?.email ?? '', phone: r?.phone ?? '', relation: r?.relation ?? 'owner',
      ownerKind: r?.ownerKind ?? 'individual', country: r?.country ?? '', language: r?.language ?? 'en', postalAddress: r?.postalAddress ?? '',
    },
  });
  const save = useMutation({
    mutationFn: (v: typeof form.values) => api.put(`/api/t/properties/${propertyId}/units/${row.unitId}/resident`, v),
    onSuccess: onSaved,
  });
  return (
    <Modal opened onClose={onClose} title={`${t('property.unit')} ${row.ref}`} size="lg">
      <form onSubmit={form.onSubmit((v) => save.mutate(v))}>
        <Stack>
          <ErrorAlert error={save.error} />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label={t('residents.fullName')} required {...form.getInputProps('fullName')} />
            <TextInput label={t('common.email')} type="email" disabled={r?.status === 'registered'}
              description={r?.status === 'registered' ? t('residents.emailLocked') : t('residents.emailHelp')} {...form.getInputProps('email')} />
            <TextInput label={t('common.phone')} {...form.getInputProps('phone')} />
            <TextInput label={t('residents.country')} description={t('residents.countryHelp')} {...form.getInputProps('country')} />
          </SimpleGrid>
          <Group>
            <SegmentedControl data={[{ value: 'owner', label: t('residents.owner') }, { value: 'tenant', label: t('residents.tenant') }]} {...form.getInputProps('relation')} />
            <SegmentedControl data={[{ value: 'individual', label: t('residents.individual') }, { value: 'company', label: t('residents.company') }]} {...form.getInputProps('ownerKind')} />
            <SegmentedControl data={[{ value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }]} {...form.getInputProps('language')} />
          </Group>
          <Textarea label={t('residents.postalAddress')} autosize minRows={2} {...form.getInputProps('postalAddress')} />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="submit" loading={save.isPending}>{t('common.save')}</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ documents tab
const DOC_CATEGORIES = ['reglement', 'minutes', 'budget', 'accounts', 'insurance', 'contract', 'notice', 'plan', 'other'] as const;
interface DocRow { id: string; title: string; category: string; file_name: string; size_bytes: number; visibility: 'staff' | 'council' | 'residents'; status: string; created_at: string; uploaded_by_name: string | null }

export function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function formatSize(bytes: number) {
  return bytes > 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function DocumentsTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const key = ['documents', propertyId];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<DocRow[]>(`/api/t/properties/${propertyId}/documents`) });
  const [file, setFile] = useState<File | null>(null);
  const form = useForm({ initialValues: { title: '', category: 'other', visibility: 'residents' as 'staff' | 'council' | 'residents' } });
  const visOptions = [{ value: 'residents', label: t('documents.visResidents') }, { value: 'council', label: t('documents.visCouncil') }, { value: 'staff', label: t('documents.visStaff') }];
  const visLabel = (v: string) => visOptions.find((o) => o.value === v)?.label ?? v;
  const upload = useMutation({
    mutationFn: async (v: typeof form.values) => api.post(`/api/t/properties/${propertyId}/documents`, { ...v, fileName: file!.name, fileBase64: await readBase64(file!) }),
    onSuccess: () => { notify.ok(t('documents.uploaded')); setFile(null); form.reset(); void qc.invalidateQueries({ queryKey: key }); },
  });
  const patch = useMutation({
    mutationFn: ({ id, ...body }: { id: string; visibility?: string; status?: string }) => api.patch(`/api/t/properties/${propertyId}/documents/${id}`, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
    onError: notify.error,
  });

  return (
    <Stack>
      {canEdit && (
        <Card withBorder>
          <form onSubmit={form.onSubmit((v) => upload.mutate(v))}>
            <Stack>
              <ErrorAlert error={upload.error} />
              <Group align="flex-end">
                <FileButton onChange={(f) => { setFile(f); if (f && !form.values.title) form.setFieldValue('title', f.name.replace(/\.[^.]+$/, '')); }}
                  accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.txt,.csv">
                  {(props) => <Button {...props} variant="light">{t('documents.choose')}</Button>}
                </FileButton>
                <Text size="sm" c={file ? undefined : 'dimmed'}>{file ? `${file.name} (${formatSize(file.size)})` : t('documents.maxSize')}</Text>
              </Group>
              {file && (
                <>
                  <SimpleGrid cols={{ base: 1, sm: 3 }}>
                    <TextInput label={t('documents.title')} required {...form.getInputProps('title')} />
                    <Select label={t('documents.category')} allowDeselect={false} data={DOC_CATEGORIES.map((c) => ({ value: c, label: t(`documents.categories.${c}`) }))} {...form.getInputProps('category')} />
                    <Select label={t('documents.visibility')} allowDeselect={false}
                      data={visOptions} {...form.getInputProps('visibility')} />
                  </SimpleGrid>
                  <Group justify="flex-end"><Button type="submit" loading={upload.isPending}>{t('documents.upload')}</Button></Group>
                </>
              )}
            </Stack>
          </form>
        </Card>
      )}
      {q.isLoading ? <PageLoader /> : <ErrorAlert error={q.error} />}
      <Table.ScrollContainer minWidth={700}>
        <Table striped fz="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('documents.title')}</Table.Th><Table.Th>{t('documents.category')}</Table.Th><Table.Th>{t('documents.visibility')}</Table.Th>
              <Table.Th>{t('documents.added')}</Table.Th><Table.Th ta="right">{t('documents.size')}</Table.Th><Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {(q.data ?? []).length === 0 && <Table.Tr><Table.Td colSpan={6}><Text c="dimmed" size="sm">{t('common.none')}</Text></Table.Td></Table.Tr>}
            {(q.data ?? []).map((d) => (
              <Table.Tr key={d.id} style={{ opacity: d.status === 'archived' ? 0.5 : 1 }}>
                <Table.Td><Anchor href={`/api/t/properties/${propertyId}/documents/${d.id}/download`}>{d.title}</Anchor><Text size="xs" c="dimmed">{d.file_name}</Text></Table.Td>
                <Table.Td>{t(`documents.categories.${d.category}`)}</Table.Td>
                <Table.Td>
                  {canEdit ? (
                    <Select size="xs" w={150} allowDeselect={false} data={visOptions} value={d.visibility} onChange={(v) => v && patch.mutate({ id: d.id, visibility: v })} />
                  ) : visLabel(d.visibility)}
                </Table.Td>
                <Table.Td>{formatDate(d.created_at)}<Text size="xs" c="dimmed">{d.uploaded_by_name}</Text></Table.Td>
                <Table.Td ta="right">{formatSize(d.size_bytes)}</Table.Td>
                <Table.Td ta="right">
                  {canEdit && (d.status === 'active'
                    ? <Button size="xs" variant="subtle" color="orange" onClick={() => patch.mutate({ id: d.id, status: 'archived' })}>{t('property.archive')}</Button>
                    : <Button size="xs" variant="subtle" onClick={() => patch.mutate({ id: d.id, status: 'active' })}>{t('property.restore')}</Button>)}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Stack>
  );
}

// ------------------------------------------------------------------ announcements tab
interface Announcement { id: string; title: string; body: string; send_email: boolean; emailed_count: number; status: string; published_at: string; author: string | null }

export function AnnouncementsTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const key = ['announcements', propertyId];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<Announcement[]>(`/api/t/properties/${propertyId}/announcements`) });
  const [open, setOpen] = useState(false);
  const form = useForm({ initialValues: { title: '', body: '', sendEmail: true } });
  const publish = useMutation({
    mutationFn: (v: typeof form.values) => api.post<{ emailed: number }>(`/api/t/properties/${propertyId}/announcements`, v),
    onSuccess: (r) => { notify.ok(t('announcements.published', { count: r.emailed })); form.reset(); setOpen(false); void qc.invalidateQueries({ queryKey: key }); },
  });
  const archive = useMutation({
    mutationFn: (id: string) => api.patch(`/api/t/properties/${propertyId}/announcements/${id}`, { status: 'archived' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
    onError: notify.error,
  });

  return (
    <Stack maw={860}>
      {canEdit && <Group justify="flex-end"><Button onClick={() => setOpen(true)}>{t('announcements.new')}</Button></Group>}
      {q.isLoading ? <PageLoader /> : <ErrorAlert error={q.error} />}
      {(q.data ?? []).length === 0 && !q.isLoading && <Text c="dimmed" size="sm">{t('common.none')}</Text>}
      {(q.data ?? []).map((n) => (
        <Card key={n.id} withBorder style={{ opacity: n.status === 'archived' ? 0.5 : 1 }}>
          <Group justify="space-between" align="flex-start">
            <div>
              <Text fw={600}>{n.title}</Text>
              <Text size="xs" c="dimmed">{formatDate(n.published_at)} · {n.author ?? '—'} · {n.send_email ? t('announcements.emailedTo', { count: n.emailed_count }) : t('announcements.portalOnly')}</Text>
            </div>
            {n.status === 'archived' ? <StatusBadge status="archived" /> : canEdit && <Button size="xs" variant="subtle" color="orange" onClick={() => archive.mutate(n.id)}>{t('property.archive')}</Button>}
          </Group>
          <Text size="sm" mt="xs" style={{ whiteSpace: 'pre-wrap' }}>{n.body}</Text>
        </Card>
      ))}
      <Modal opened={open} onClose={() => setOpen(false)} title={t('announcements.new')} size="lg">
        <form onSubmit={form.onSubmit((v) => publish.mutate(v))}>
          <Stack>
            <ErrorAlert error={publish.error} />
            <TextInput label={t('announcements.title')} required maxLength={160} {...form.getInputProps('title')} />
            <Textarea label={t('announcements.body')} required autosize minRows={5} maxLength={8000} {...form.getInputProps('body')} />
            <Checkbox label={t('announcements.sendEmail')} {...form.getInputProps('sendEmail', { type: 'checkbox' })} />
            <Alert variant="light" color="gray">{t('announcements.languageNote')}</Alert>
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
              <Button type="submit" loading={publish.isPending}>{t('announcements.publish')}</Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </Stack>
  );
}

import {
  Alert, Anchor, Badge, Button, Card, Checkbox, Drawer, FileButton, Group, Image, Modal, NumberInput, Select, SimpleGrid, Stack, Table, Text, Textarea, TextInput, Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, formatDate, formatRs } from '../api';
import { ErrorAlert, PageLoader, useNotify } from '../ui';
import { BankStatementsCard } from './bank';
import { fmtDate } from './finance';
import { readBase64 } from './property-people';
import { ArrearsAlertBanner, InterestModal, RecoveryBadges, RecoveryDrawer, RecoverySettingsModal, type RecoveryState } from './recovery';

const toCents = (v: number | string) => Math.round(Number(v || 0) * 100);
export const PAY_METHODS = ['bank_transfer', 'juice', 'cheque', 'cash', 'other'] as const;
export const INCIDENT_CATEGORIES = ['plumbing', 'electricity', 'lift', 'security', 'cleaning', 'garden', 'common_areas', 'noise', 'other'] as const;
export const URGENCIES = ['low', 'normal', 'high', 'emergency'] as const;
const INCIDENT_STATUSES = ['new', 'acknowledged', 'in_progress', 'resolved', 'closed', 'rejected'] as const;
export const STATUS_COLOR: Record<string, string> = {
  new: 'red', acknowledged: 'blue', in_progress: 'orange', resolved: 'teal', closed: 'gray', rejected: 'gray',
  pending: 'blue', confirmed: 'teal', active: 'teal', reversed: 'red',
};
export const URGENCY_COLOR: Record<string, string> = { low: 'gray', normal: 'blue', high: 'orange', emergency: 'red' };

function refresh(qc: ReturnType<typeof useQueryClient>, propertyId: string) {
  for (const k of ['declarations', 'payments', 'arrears', 'accounts', 'statement', 'dashboard', 'incidents', 'incident']) void qc.invalidateQueries({ queryKey: [k] });
  void qc.invalidateQueries({ queryKey: ['declarations', propertyId] });
}

// ------------------------------------------------------------------ payments tab (staff)
interface Declaration { id: string; unit_id: string; ref: string; amount_cents: number; paid_on: string; method: string; reference: string | null; note: string | null; proof_id: string | null; created_at: string; declared_by_name: string | null }
interface Receipt { id: string; receipt_number: number; ref: string; unit_id: string; amount_cents: number; paid_on: string; method: string; reference: string | null; status: string; reverse_reason: string | null; emailed_at: string | null; recorded_by_name: string | null }
interface AccountOption { unit_id: string; ref: string; full_name: string | null; balance_cents: number }

export function PaymentsTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const declarations = useQuery({ queryKey: ['declarations', propertyId], queryFn: () => api.get<Declaration[]>(`/api/t/properties/${propertyId}/declarations`) });
  const receipts = useQuery({ queryKey: ['payments', propertyId], queryFn: () => api.get<Receipt[]>(`/api/t/properties/${propertyId}/payments`) });
  const [recording, setRecording] = useState(false);
  const [rejecting, setRejecting] = useState<Declaration | null>(null);
  const [reversing, setReversing] = useState<Receipt | null>(null);
  const [reason, setReason] = useState('');

  const confirm = useMutation({
    mutationFn: (d: Declaration) => api.post<{ receiptNumber: number; emailed: boolean }>(`/api/t/properties/${propertyId}/declarations/${d.id}/confirm`),
    onSuccess: (r) => { notify.ok(t('payments.confirmed', { n: r.receiptNumber })); refresh(qc, propertyId); },
    onError: notify.error,
  });
  const reject = useMutation({
    mutationFn: () => api.post(`/api/t/properties/${propertyId}/declarations/${rejecting!.id}/reject`, { reason }),
    onSuccess: () => { setRejecting(null); setReason(''); refresh(qc, propertyId); }, onError: notify.error,
  });
  const reverse = useMutation({
    mutationFn: () => api.post(`/api/t/properties/${propertyId}/payments/${reversing!.id}/reverse`, { reason }),
    onSuccess: () => { setReversing(null); setReason(''); refresh(qc, propertyId); }, onError: notify.error,
  });

  return (
    <Stack>
      <Card withBorder>
        <Group justify="space-between" mb="xs">
          <Title order={5}>{t('payments.toConfirm')} {declarations.data?.length ? <Badge ml="xs">{declarations.data.length}</Badge> : null}</Title>
          {canEdit && <Button onClick={() => setRecording(true)}>{t('payments.record')}</Button>}
        </Group>
        {declarations.isLoading ? <PageLoader /> : (declarations.data ?? []).length === 0 ? <Text size="sm" c="dimmed">{t('payments.nothingToConfirm')}</Text> : (
          <Table.ScrollContainer minWidth={760}>
            <Table fz="sm" striped>
              <Table.Thead><Table.Tr><Table.Th>{t('property.unitRef')}</Table.Th><Table.Th>{t('payments.declaredBy')}</Table.Th><Table.Th>{t('payments.paidOn')}</Table.Th><Table.Th>{t('payments.method')}</Table.Th><Table.Th>{t('finance.reference')}</Table.Th><Table.Th ta="right">{t('finance.amount')}</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {(declarations.data ?? []).map((d) => (
                  <Table.Tr key={d.id}>
                    <Table.Td fw={500}>{d.ref}</Table.Td>
                    <Table.Td>{d.declared_by_name ?? '—'}<Text size="xs" c="dimmed">{formatDate(d.created_at)}</Text>{d.note && <Text size="xs">{d.note}</Text>}</Table.Td>
                    <Table.Td>{fmtDate(d.paid_on)}</Table.Td>
                    <Table.Td>{t(`payments.methods.${d.method}`)}</Table.Td>
                    <Table.Td>{d.reference ?? '—'}{d.proof_id && <Anchor display="block" size="xs" href={`/api/t/properties/${propertyId}/declarations/${d.id}/proof`} target="_blank">{t('payments.proof')}</Anchor>}</Table.Td>
                    <Table.Td ta="right" fw={500}>{formatRs(d.amount_cents)}</Table.Td>
                    <Table.Td ta="right">
                      {canEdit && (
                        <Group gap={4} justify="flex-end" wrap="nowrap">
                          <Button size="xs" loading={confirm.isPending && confirm.variables?.id === d.id} onClick={() => confirm.mutate(d)}>{t('payments.confirm')}</Button>
                          <Button size="xs" variant="subtle" color="red" onClick={() => setRejecting(d)}>{t('payments.reject')}</Button>
                        </Group>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
        <Text size="xs" c="dimmed" mt="xs">{t('payments.checkBank')}</Text>
      </Card>

      <BankStatementsCard propertyId={propertyId} canEdit={canEdit} />

      <Card withBorder>
        <Title order={5} mb="xs">{t('payments.receipts')}</Title>
        {receipts.isLoading ? <PageLoader /> : (receipts.data ?? []).length === 0 ? <Text size="sm" c="dimmed">{t('common.none')}</Text> : (
          <Table.ScrollContainer minWidth={700}>
            <Table fz="sm" striped>
              <Table.Thead><Table.Tr><Table.Th>No.</Table.Th><Table.Th>{t('payments.paidOn')}</Table.Th><Table.Th>{t('property.unitRef')}</Table.Th><Table.Th>{t('payments.method')}</Table.Th><Table.Th ta="right">{t('finance.amount')}</Table.Th><Table.Th>{t('common.status')}</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {(receipts.data ?? []).map((r) => (
                  <Table.Tr key={r.id} style={{ opacity: r.status === 'reversed' ? 0.6 : 1 }}>
                    <Table.Td>{r.receipt_number}</Table.Td><Table.Td>{fmtDate(r.paid_on)}</Table.Td><Table.Td fw={500}>{r.ref}</Table.Td>
                    <Table.Td>{t(`payments.methods.${r.method}`)}{r.reference && <Text size="xs" c="dimmed">{r.reference}</Text>}</Table.Td>
                    <Table.Td ta="right">{formatRs(r.amount_cents)}</Table.Td>
                    <Table.Td><Badge color={STATUS_COLOR[r.status]} variant="light">{t(`payments.status.${r.status}`)}</Badge>{r.reverse_reason && <Text size="xs" c="dimmed">{r.reverse_reason}</Text>}</Table.Td>
                    <Table.Td ta="right">
                      <Group gap={4} justify="flex-end" wrap="nowrap">
                        <Anchor size="sm" href={`/api/t/properties/${propertyId}/payments/${r.id}/receipt`} target="_blank">PDF</Anchor>
                        {canEdit && r.status === 'active' && <Button size="compact-xs" variant="subtle" color="red" onClick={() => setReversing(r)}>{t('payments.reverse')}</Button>}
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Card>

      {recording && <RecordPaymentModal propertyId={propertyId} onClose={() => setRecording(false)} />}
      <Modal opened={!!rejecting || !!reversing} onClose={() => { setRejecting(null); setReversing(null); }} title={rejecting ? t('payments.reject') : t('payments.reverse')}>
        <Stack>
          <Text size="sm">{rejecting ? t('payments.rejectText') : t('payments.reverseText')}</Text>
          <Textarea label={t('finance.reason')} required value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => { setRejecting(null); setReversing(null); }}>{t('common.cancel')}</Button>
            <Button color="red" disabled={reason.trim().length < 5} loading={reject.isPending || reverse.isPending} onClick={() => (rejecting ? reject.mutate() : reverse.mutate())}>
              {rejecting ? t('payments.reject') : t('payments.reverse')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

function RecordPaymentModal({ propertyId, onClose }: { propertyId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const accounts = useQuery({ queryKey: ['accounts', propertyId], queryFn: () => api.get<AccountOption[]>(`/api/t/properties/${propertyId}/accounts`) });
  const [unitId, setUnitId] = useState<string | null>(null);
  const [amountRs, setAmount] = useState<number | string>('');
  const [paidOn, setPaidOn] = useState(new Date().toISOString().slice(0, 10));
  const [method, setMethod] = useState<string>('bank_transfer');
  const [reference, setReference] = useState('');
  const save = useMutation({
    mutationFn: () => api.post<{ receiptNumber: number }>(`/api/t/properties/${propertyId}/payments`, { unitId, amountCents: toCents(amountRs), paidOn, method, reference: reference || null }),
    onSuccess: (r) => { notify.ok(t('payments.confirmed', { n: r.receiptNumber })); refresh(qc, propertyId); onClose(); },
  });
  const selected = accounts.data?.find((a) => a.unit_id === unitId);
  return (
    <Modal opened onClose={onClose} title={t('payments.record')}>
      <Stack>
        <ErrorAlert error={save.error} />
        <Select label={t('payments.account')} searchable required value={unitId} onChange={setUnitId}
          data={(accounts.data ?? []).map((a) => ({ value: a.unit_id, label: `${a.ref}${a.full_name ? ` — ${a.full_name}` : ''} (${formatRs(a.balance_cents)})` }))} />
        {selected && selected.balance_cents > 0 && <Button size="compact-xs" variant="subtle" w="fit-content" onClick={() => setAmount(selected.balance_cents / 100)}>{t('payments.useBalance', { amount: formatRs(selected.balance_cents) })}</Button>}
        <NumberInput label={t('payments.amountRs')} required min={0.01} decimalScale={2} thousandSeparator="," value={amountRs} onChange={setAmount} />
        <SimpleGrid cols={2}>
          <TextInput type="date" label={t('payments.paidOn')} required value={paidOn} onChange={(e) => setPaidOn(e.currentTarget.value)} />
          <Select label={t('payments.method')} allowDeselect={false} value={method} onChange={(v) => setMethod(v ?? 'bank_transfer')} data={PAY_METHODS.map((m) => ({ value: m, label: t(`payments.methods.${m}`) }))} />
        </SimpleGrid>
        <TextInput label={t('payments.bankReference')} value={reference} onChange={(e) => setReference(e.currentTarget.value)} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
          <Button disabled={!unitId || toCents(amountRs) <= 0} loading={save.isPending} onClick={() => save.mutate()}>{t('payments.saveReceipt')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

// ------------------------------------------------------------------ arrears tab (staff)
interface ArrearsRow {
  unitId: string; ref: string; residentName: string | null; email: string | null; lastReminder: string | null;
  buckets: { not_due: number; d0_30: number; d31_60: number; d61_90: number; d90_plus: number }; overdue: number; credit: number; oldestDue: string | null; daysOverdue: number;
  recovery: RecoveryState | null;
}

export function ArrearsTab({ propertyId, canEdit, role }: { propertyId: string; canEdit: boolean; role: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const q = useQuery({ queryKey: ['arrears', propertyId], queryFn: () => api.get<ArrearsRow[]>(`/api/t/properties/${propertyId}/arrears`) });
  const [onlyOverdue, setOnlyOverdue] = useState(true);
  const [openUnit, setOpenUnit] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [interest, setInterest] = useState(false);
  const send = useMutation({
    mutationFn: (body: { unitIds?: string[]; allOverdue?: boolean }) => api.post<{ sent: number; skipped: { reason: string }[] }>(`/api/t/properties/${propertyId}/reminders`, body),
    onSuccess: (r) => {
      const why = [...new Set(r.skipped.map((s) => s.reason))].map((k) => t(`arrears.skip.${k}`)).join(', ');
      notify.ok(t('arrears.sent', { sent: r.sent, skipped: r.skipped.length }) + (why ? ` (${why})` : ''));
      void qc.invalidateQueries({ queryKey: ['arrears', propertyId] });
    },
    onError: notify.error,
  });
  if (q.isLoading) return <PageLoader />;
  const rows = (q.data ?? []).filter((r) => !onlyOverdue || r.overdue > 0);
  const total = (k: keyof ArrearsRow['buckets']) => (q.data ?? []).reduce((s, r) => s + r.buckets[k], 0);
  return (
    <Stack>
      <ArrearsAlertBanner propertyId={propertyId} />
      <Group justify="space-between">
        <Checkbox label={t('arrears.onlyOverdue')} checked={onlyOverdue} onChange={(e) => setOnlyOverdue(e.currentTarget.checked)} />
        <Group gap="xs">
          {role === 'manager_admin' && <Button variant="default" onClick={() => setSettings(true)}>{t('recovery.settings')}</Button>}
          <Button variant="default" onClick={() => setInterest(true)}>{t('recovery.interestTitle')}</Button>
          {canEdit && <Button loading={send.isPending} onClick={() => { if (confirm(t('arrears.confirmAll'))) send.mutate({ allOverdue: true }); }}>{t('arrears.remindAll')}</Button>}
        </Group>
      </Group>
      {settings && <RecoverySettingsModal propertyId={propertyId} onClose={() => setSettings(false)} />}
      {interest && <InterestModal propertyId={propertyId} canPost={role === 'manager_admin' || role === 'accountant'} onClose={() => setInterest(false)} />}
      {openUnit && <RecoveryDrawer propertyId={propertyId} unitId={openUnit} canEdit={canEdit} onClose={() => setOpenUnit(null)} />}
      <Table.ScrollContainer minWidth={860}>
        <Table fz="sm" striped>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('property.unitRef')}</Table.Th><Table.Th>{t('residents.resident')}</Table.Th>
              <Table.Th ta="right">0–30</Table.Th><Table.Th ta="right">31–60</Table.Th><Table.Th ta="right">61–90</Table.Th><Table.Th ta="right">90+</Table.Th>
              <Table.Th ta="right">{t('arrears.overdue')}</Table.Th><Table.Th ta="right">{t('arrears.notDue')}</Table.Th><Table.Th>{t('recovery.stage')}</Table.Th><Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.length === 0 && <Table.Tr><Table.Td colSpan={10}><Text size="sm" c="dimmed">{t('arrears.none')}</Text></Table.Td></Table.Tr>}
            {rows.map((r) => (
              <Table.Tr key={r.unitId}>
                <Table.Td fw={500}>{r.ref}</Table.Td>
                <Table.Td>{r.residentName ?? '—'}{!r.email && <Text size="xs" c="orange">{t('finance.noEmail')}</Text>}</Table.Td>
                {(['d0_30', 'd31_60', 'd61_90', 'd90_plus'] as const).map((k) => <Table.Td key={k} ta="right" c={r.buckets[k] && k === 'd90_plus' ? 'red' : undefined}>{r.buckets[k] ? formatRs(r.buckets[k]) : ''}</Table.Td>)}
                <Table.Td ta="right" fw={600} c={r.overdue > 0 ? 'orange.8' : undefined}>{formatRs(r.overdue)}</Table.Td>
                <Table.Td ta="right">{r.buckets.not_due ? formatRs(r.buckets.not_due) : ''}{r.credit > 0 && <Text size="xs" c="teal">{t('arrears.credit', { amount: formatRs(r.credit) })}</Text>}</Table.Td>
                <Table.Td>
                  <RecoveryBadges r={r.recovery} />
                  {r.lastReminder && <Text size="xs" c="dimmed">{t('arrears.lastReminder')}: {formatDate(r.lastReminder).slice(0, 10)}</Text>}
                </Table.Td>
                <Table.Td ta="right">
                  <Group gap={4} justify="flex-end" wrap="nowrap">
                    {canEdit && r.overdue > 0 && r.email && r.recovery?.next === 'reminder' && <Button size="compact-xs" variant="light" onClick={() => send.mutate({ unitIds: [r.unitId] })}>{t('arrears.remind')}</Button>}
                    {(r.overdue > 0 || r.recovery) && <Button size="compact-xs" variant="subtle" onClick={() => setOpenUnit(r.unitId)}>{t('recovery.open')}</Button>}
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
          <Table.Tfoot>
            <Table.Tr>
              <Table.Th colSpan={2}>{t('common.total')}</Table.Th>
              {(['d0_30', 'd31_60', 'd61_90', 'd90_plus'] as const).map((k) => <Table.Th key={k} ta="right">{formatRs(total(k))}</Table.Th>)}
              <Table.Th ta="right">{formatRs((q.data ?? []).reduce((s, r) => s + r.overdue, 0))}</Table.Th><Table.Th ta="right">{formatRs(total('not_due'))}</Table.Th><Table.Th colSpan={2} />
            </Table.Tr>
          </Table.Tfoot>
        </Table>
      </Table.ScrollContainer>
      <Text size="xs" c="dimmed">{t('arrears.help')}</Text>
    </Stack>
  );
}

// ------------------------------------------------------------------ incidents tab (staff)
interface IncidentRow { id: string; number: number; title: string; category: string; urgency: string; status: string; assigned_to: string | null; reporter_name: string | null; location: string | null; created_at: string; unit_ref: string | null }
export interface IncidentUpdate { id: string; author_name: string | null; from_staff: boolean; message: string | null; status_change: string | null; attachment_id: string | null; created_at: string }

export function IncidentsTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const [openOnly, setOpenOnly] = useState(true);
  const q = useQuery({ queryKey: ['incidents', propertyId, openOnly], queryFn: () => api.get<IncidentRow[]>(`/api/t/properties/${propertyId}/incidents${openOnly ? '?open=1' : ''}`) });
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  return (
    <Stack>
      <Group justify="space-between">
        <Checkbox label={t('incidents.openOnly')} checked={openOnly} onChange={(e) => setOpenOnly(e.currentTarget.checked)} />
        {canEdit && <Button onClick={() => setCreating(true)}>{t('incidents.new')}</Button>}
      </Group>
      {q.isLoading ? <PageLoader /> : (
        <Table.ScrollContainer minWidth={760}>
          <Table fz="sm" striped highlightOnHover>
            <Table.Thead><Table.Tr><Table.Th>#</Table.Th><Table.Th>{t('incidents.title')}</Table.Th><Table.Th>{t('incidents.category')}</Table.Th><Table.Th>{t('incidents.urgency')}</Table.Th><Table.Th>{t('common.status')}</Table.Th><Table.Th>{t('incidents.reportedBy')}</Table.Th><Table.Th>{t('incidents.assignedTo')}</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {(q.data ?? []).length === 0 && <Table.Tr><Table.Td colSpan={7}><Text size="sm" c="dimmed">{t('common.none')}</Text></Table.Td></Table.Tr>}
              {(q.data ?? []).map((i) => (
                <Table.Tr key={i.id} style={{ cursor: 'pointer' }} onClick={() => setOpen(i.id)}>
                  <Table.Td>{i.number}</Table.Td>
                  <Table.Td fw={500}>{i.title}<Text size="xs" c="dimmed">{formatDate(i.created_at)}{i.location ? ` · ${i.location}` : ''}</Text></Table.Td>
                  <Table.Td>{t(`incidents.categories.${i.category}`)}</Table.Td>
                  <Table.Td><Badge color={URGENCY_COLOR[i.urgency]} variant="light">{t(`incidents.urgencies.${i.urgency}`)}</Badge></Table.Td>
                  <Table.Td><Badge color={STATUS_COLOR[i.status]} variant="light">{t(`incidents.statuses.${i.status}`)}</Badge></Table.Td>
                  <Table.Td>{i.reporter_name ?? '—'}{i.unit_ref && <Text size="xs" c="dimmed">{i.unit_ref}</Text>}</Table.Td>
                  <Table.Td>{i.assigned_to ?? '—'}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      {open && <IncidentDrawer propertyId={propertyId} incidentId={open} canEdit={canEdit} onClose={() => setOpen(null)} />}
      {creating && <NewIncidentModal url={`/api/t/properties/${propertyId}/incidents`} staff onClose={() => setCreating(false)} />}
    </Stack>
  );
}

function IncidentDrawer({ propertyId, incidentId, canEdit, onClose }: { propertyId: string; incidentId: string; canEdit: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const q = useQuery({ queryKey: ['incident', incidentId], queryFn: () => api.get<{ incident: IncidentRow & { description: string }; updates: IncidentUpdate[] }>(`/api/t/properties/${propertyId}/incidents/${incidentId}`) });
  const [status, setStatus] = useState<string | null>(null);
  const [assigned, setAssigned] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const save = useMutation({
    mutationFn: () => api.patch(`/api/t/properties/${propertyId}/incidents/${incidentId}`, {
      ...(status ? { status } : {}), ...(assigned !== null ? { assignedTo: assigned } : {}), ...(message.trim() ? { message: message.trim() } : {}),
    }),
    onSuccess: () => { setMessage(''); setStatus(null); setAssigned(null); notify.ok(t('common.saved')); void qc.invalidateQueries({ queryKey: ['incident', incidentId] }); void qc.invalidateQueries({ queryKey: ['incidents'] }); },
    onError: notify.error,
  });
  const i = q.data?.incident;
  return (
    <Drawer opened onClose={onClose} position="right" size="lg" title={i ? `#${i.number} — ${i.title}` : ''}>
      {!q.data || !i ? <PageLoader /> : (
        <Stack>
          <Group gap="xs">
            <Badge color={STATUS_COLOR[i.status]} variant="light">{t(`incidents.statuses.${i.status}`)}</Badge>
            <Badge color={URGENCY_COLOR[i.urgency]} variant="light">{t(`incidents.urgencies.${i.urgency}`)}</Badge>
            <Badge variant="outline">{t(`incidents.categories.${i.category}`)}</Badge>
          </Group>
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{i.description}</Text>
          <Text size="xs" c="dimmed">{i.reporter_name}{i.unit_ref ? ` · ${i.unit_ref}` : ''}{i.location ? ` · ${i.location}` : ''} · {formatDate(i.created_at)}</Text>
          <Timeline updates={q.data.updates} photoUrl={(aid) => `/api/t/properties/${propertyId}/incidents/${incidentId}/attachments/${aid}`} />
          {canEdit && (
            <Card withBorder>
              <Stack>
                <SimpleGrid cols={2}>
                  <Select label={t('incidents.changeStatus')} value={status ?? i.status} onChange={setStatus} allowDeselect={false}
                    data={INCIDENT_STATUSES.map((s) => ({ value: s, label: t(`incidents.statuses.${s}`) }))} />
                  <TextInput label={t('incidents.assignedTo')} placeholder={t('incidents.assignedPlaceholder')} value={assigned ?? i.assigned_to ?? ''} onChange={(e) => setAssigned(e.currentTarget.value)} />
                </SimpleGrid>
                <Textarea label={t('incidents.messageToReporter')} autosize minRows={2} value={message} onChange={(e) => setMessage(e.currentTarget.value)} />
                <Group justify="flex-end"><Button loading={save.isPending} onClick={() => save.mutate()}>{t('common.save')}</Button></Group>
              </Stack>
            </Card>
          )}
        </Stack>
      )}
    </Drawer>
  );
}

export function Timeline({ updates, photoUrl }: { updates: IncidentUpdate[]; photoUrl: (attachmentId: string) => string }) {
  const { t } = useTranslation();
  if (!updates.length) return null;
  return (
    <Stack gap="xs">
      {updates.map((u) => (
        <Card key={u.id} withBorder padding="xs" bg={u.from_staff ? 'teal.0' : undefined}>
          <Text size="xs" c="dimmed">{u.author_name ?? '—'} · {formatDate(u.created_at)}</Text>
          {u.status_change && <Text size="sm" fw={500}>→ {t(`incidents.statuses.${u.status_change}`)}</Text>}
          {u.message && <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{u.message}</Text>}
          {u.attachment_id && <Anchor href={photoUrl(u.attachment_id)} target="_blank"><Image src={photoUrl(u.attachment_id)} mah={180} w="auto" fit="contain" radius="sm" alt="" /></Anchor>}
        </Card>
      ))}
    </Stack>
  );
}

/** Report an incident (staff on behalf of someone, or resident from the portal). */
export function NewIncidentModal({ url, staff = false, units, onClose, onCreated }: {
  url: string; staff?: boolean; units?: { value: string; label: string }[]; onClose: () => void; onCreated?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('other');
  const [urgency, setUrgency] = useState('normal');
  const [location, setLocation] = useState('');
  const [reporterName, setReporterName] = useState('');
  const [unitId, setUnitId] = useState<string | null>(units?.[0]?.value ?? null);
  const [photo, setPhoto] = useState<File | null>(null);
  const create = useMutation({
    mutationFn: async () => api.post(url, {
      title, description, category, urgency, location: location || null,
      ...(staff ? { reporterName: reporterName || undefined } : { unitId }),
      ...(photo ? { photo: { fileName: photo.name, fileBase64: await readBase64(photo) } } : {}),
    }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['incidents'] }); void qc.invalidateQueries({ queryKey: ['r-incidents'] }); onCreated?.(); onClose(); },
  });
  return (
    <Modal opened onClose={onClose} title={t('incidents.new')} size="lg">
      <Stack>
        <ErrorAlert error={create.error} />
        {units && units.length > 1 && <Select label={t('property.unit')} allowDeselect={false} value={unitId} onChange={setUnitId} data={units} />}
        <TextInput label={t('incidents.title')} required maxLength={160} value={title} onChange={(e) => setTitle(e.currentTarget.value)} placeholder={t('incidents.titlePlaceholder')} />
        <Textarea label={t('incidents.description')} required autosize minRows={3} value={description} onChange={(e) => setDescription(e.currentTarget.value)} />
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <Select label={t('incidents.category')} allowDeselect={false} value={category} onChange={(v) => setCategory(v ?? 'other')} data={INCIDENT_CATEGORIES.map((c) => ({ value: c, label: t(`incidents.categories.${c}`) }))} />
          <Select label={t('incidents.urgency')} allowDeselect={false} value={urgency} onChange={(v) => setUrgency(v ?? 'normal')} data={URGENCIES.map((u) => ({ value: u, label: t(`incidents.urgencies.${u}`) }))} />
          <TextInput label={t('incidents.location')} placeholder={t('incidents.locationPlaceholder')} value={location} onChange={(e) => setLocation(e.currentTarget.value)} />
          {staff && <TextInput label={t('incidents.reportedBy')} value={reporterName} onChange={(e) => setReporterName(e.currentTarget.value)} />}
        </SimpleGrid>
        <Group>
          <FileButton onChange={setPhoto} accept="image/jpeg,image/png,image/webp,application/pdf">{(props) => <Button {...props} variant="light">{t('incidents.addPhoto')}</Button>}</FileButton>
          {photo && <Text size="sm">{photo.name}</Text>}
        </Group>
        {urgency === 'emergency' && <Alert color="red" variant="light">{t('incidents.emergencyNote')}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
          <Button disabled={title.trim().length < 3 || description.trim().length < 3} loading={create.isPending} onClick={() => create.mutate()}>{t('incidents.send')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

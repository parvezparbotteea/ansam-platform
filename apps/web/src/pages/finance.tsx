import {
  ActionIcon, Alert, Anchor, Badge, Button, Card, Drawer, Group, Modal, NumberInput, Select, SimpleGrid, Stack, Table, Text, Textarea, TextInput, Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError, formatRs } from '../api';
import { ErrorAlert, PageLoader, useErrorText, useNotify } from '../ui';
import { TransferModal, TransfersCard } from './transfers';
import { EtatDateModal, EtatsDatesCard } from './recovery';
import { YearEndCard } from './yearend';

const toCents = (v: number | string) => Math.round(Number(v || 0) * 100);
const toRupees = (c: number) => c / 100;
export const fmtDate = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—');

interface KeyRow { id: string; code: string; name: string; status: string; balanced: boolean }
interface BudgetRow { id: string; label: string; yearStart: string; schedule: string; status: string; operatingCents: number; reserveCents: number; approvedAt: string | null }
interface BudgetDetail {
  budget: { id: string; label: string; yearStart: string; schedule: string; status: 'draft' | 'approved' | 'closed'; reserveCents: number; approvedAt: string | null; approvalNote: string | null };
  lines: { id: string; heading: string; keyId: string; amountCents: number }[];
  operatingCents: number; minReserveCents: number;
  periods: { index: number; label: string; start: string; end: string; due: string; call: null | { id: string; status: string; number: number; totalCents: number } }[];
}

const STATUS_COLOR: Record<string, string> = { draft: 'gray', approved: 'teal', closed: 'dark', issued: 'teal', cancelled: 'red' };

// ------------------------------------------------------------------ budget & calls tab
export function FinanceTab({ propertyId, keys, canEdit, yearStartMonth }: { propertyId: string; keys: KeyRow[]; canEdit: boolean; yearStartMonth: number }) {
  const { t } = useTranslation();
  const budgets = useQuery({ queryKey: ['budgets', propertyId], queryFn: () => api.get<BudgetRow[]>(`/api/t/properties/${propertyId}/budgets`) });
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [openCall, setOpenCall] = useState<string | null>(null);

  useEffect(() => {
    if (!selected && budgets.data?.length) setSelected(budgets.data[0]!.id);
  }, [budgets.data, selected]);

  if (budgets.isLoading) return <PageLoader />;
  return (
    <Stack>
      <Group justify="space-between">
        <Group>
          {(budgets.data?.length ?? 0) > 0 && (
            <Select w={260} allowDeselect={false} value={selected} onChange={setSelected}
              data={(budgets.data ?? []).map((b) => ({ value: b.id, label: `${b.label} — ${t(`finance.status.${b.status}`)}` }))} />
          )}
        </Group>
        {canEdit && <Button onClick={() => setCreating(true)}>{t('finance.newBudget')}</Button>}
      </Group>
      {(budgets.data?.length ?? 0) === 0 && <Alert variant="light">{t('finance.noBudget')}</Alert>}
      {selected && <BudgetEditor key={selected} propertyId={propertyId} budgetId={selected} keys={keys} canEdit={canEdit} onOpenCall={setOpenCall} />}
      <CallsList propertyId={propertyId} onOpen={setOpenCall} />
      {creating && <NewBudgetModal propertyId={propertyId} budgets={budgets.data ?? []} yearStartMonth={yearStartMonth} onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); setSelected(id); }} />}
      {openCall && <CallDrawer propertyId={propertyId} callId={openCall} canEdit={canEdit} onClose={() => setOpenCall(null)} />}
    </Stack>
  );
}

function NewBudgetModal({ propertyId, budgets, yearStartMonth, onClose, onCreated }: {
  propertyId: string; budgets: BudgetRow[]; yearStartMonth: number; onClose: () => void; onCreated: (id: string) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const now = new Date();
  const nextYear = now.getMonth() + 1 >= yearStartMonth ? now.getFullYear() + 1 : now.getFullYear();
  const [year, setYear] = useState<number | string>(nextYear);
  const [schedule, setSchedule] = useState('quarterly');
  const [copyFrom, setCopyFrom] = useState<string | null>(budgets[0]?.id ?? null);
  const yearStart = `${year}-${String(yearStartMonth).padStart(2, '0')}-01`;
  const label = yearStartMonth === 1 ? String(year) : `${year}/${String(Number(year) + 1).slice(2)}`;
  const create = useMutation({
    mutationFn: () => api.post<{ id: string }>(`/api/t/properties/${propertyId}/budgets`, { label, yearStart, schedule, copyFromBudgetId: copyFrom ?? undefined }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['budgets', propertyId] }); onCreated(r.id); },
  });
  return (
    <Modal opened onClose={onClose} title={t('finance.newBudget')}>
      <Stack>
        <ErrorAlert error={create.error} />
        <NumberInput label={t('finance.year')} description={t('finance.yearHelp', { start: fmtDate(yearStart) })} min={2020} max={2100} value={year} onChange={setYear} />
        <Select label={t('finance.schedule')} description={t('finance.scheduleHelp')} allowDeselect={false} value={schedule} onChange={(v) => setSchedule(v ?? 'quarterly')}
          data={['quarterly', 'monthly', 'half_yearly', 'yearly'].map((s) => ({ value: s, label: t(`finance.schedules.${s}`) }))} />
        {budgets.length > 0 && (
          <Select label={t('finance.copyFrom')} clearable value={copyFrom} onChange={setCopyFrom} data={budgets.map((b) => ({ value: b.id, label: b.label }))} />
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
          <Button loading={create.isPending} onClick={() => create.mutate()}>{t('common.create')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function BudgetEditor({ propertyId, budgetId, keys, canEdit, onOpenCall }: {
  propertyId: string; budgetId: string; keys: KeyRow[]; canEdit: boolean; onOpenCall: (id: string) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const errorText = useErrorText();
  const key = ['budget', budgetId];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<BudgetDetail>(`/api/t/properties/${propertyId}/budgets/${budgetId}`) });
  const [lines, setLines] = useState<{ heading: string; keyId: string; amount: number | string }[]>([]);
  const [reserve, setReserve] = useState<number | string>(0);
  const [schedule, setSchedule] = useState('quarterly');
  const [approving, setApproving] = useState(false);
  const activeKeys = keys.filter((k) => k.status === 'active');
  const general = keys.find((k) => k.code === 'GEN') ?? activeKeys[0];

  useEffect(() => {
    if (!q.data) return;
    setLines(q.data.lines.map((l) => ({ heading: l.heading, keyId: l.keyId, amount: toRupees(l.amountCents) })));
    setReserve(toRupees(q.data.budget.reserveCents));
    setSchedule(q.data.budget.schedule);
  }, [q.data]);

  const refresh = () => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['budgets', propertyId] }); void qc.invalidateQueries({ queryKey: ['calls', propertyId] }); };
  const save = useMutation({
    mutationFn: () => api.put(`/api/t/properties/${propertyId}/budgets/${budgetId}`, {
      label: q.data!.budget.label, schedule, reserveCents: toCents(reserve),
      lines: lines.filter((l) => l.heading.trim()).map((l) => ({ heading: l.heading.trim(), keyId: l.keyId, amountCents: toCents(l.amount) })),
    }),
    onSuccess: () => { notify.ok(t('common.saved')); refresh(); },
    onError: notify.error,
  });
  const reopen = useMutation({ mutationFn: () => api.post(`/api/t/properties/${propertyId}/budgets/${budgetId}/reopen`), onSuccess: refresh, onError: notify.error });
  const prepare = useMutation({
    mutationFn: (periodIndex: number) => api.post<{ id: string }>(`/api/t/properties/${propertyId}/budgets/${budgetId}/calls`, { periodIndex }),
    onSuccess: (r) => { refresh(); onOpenCall(r.id); },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'keys_not_balanced') notify.error(new ApiError(409, 'keys_not_balanced', {}));
      else notify.error(e);
    },
  });

  if (q.isLoading || !q.data) return <PageLoader />;
  const b = q.data.budget;
  const draft = b.status === 'draft' && canEdit;
  const operating = lines.reduce((s, l) => s + toCents(l.amount), 0);
  const minReserve = Math.ceil(operating * 0.05);
  const reserveLow = toCents(reserve) < minReserve;

  return (
    <Stack>
      <Card withBorder>
        <Group justify="space-between" mb="sm">
          <Group>
            <Title order={4}>{t('finance.budget')} {b.label}</Title>
            <Badge color={STATUS_COLOR[b.status]} variant="light">{t(`finance.status.${b.status}`)}</Badge>
            {b.approvedAt && <Text size="xs" c="dimmed">{t('finance.approvedOn', { date: fmtDate(b.approvedAt) })}{b.approvalNote ? ` — ${b.approvalNote}` : ''}</Text>}
          </Group>
          <Group>
            {draft && <Button variant="default" loading={save.isPending} onClick={() => save.mutate()}>{t('common.save')}</Button>}
            {draft && <Button onClick={() => setApproving(true)}>{t('finance.approve')}</Button>}
            {b.status === 'approved' && canEdit && <Button variant="subtle" color="orange" onClick={() => reopen.mutate()}>{t('finance.reopen')}</Button>}
          </Group>
        </Group>
        <Table fz="sm">
          <Table.Thead><Table.Tr><Table.Th>{t('finance.heading')}</Table.Th><Table.Th w={200}>{t('finance.key')}</Table.Th><Table.Th w={180} ta="right">{t('finance.annualAmount')}</Table.Th>{draft && <Table.Th w={40} />}</Table.Tr></Table.Thead>
          <Table.Tbody>
            {lines.map((l, i) => (
              <Table.Tr key={i}>
                <Table.Td miw={220}>{draft ? <TextInput size="xs" miw={200} value={l.heading} onChange={(e) => { const v = e.currentTarget.value; setLines((ls) => ls.map((x, j) => j === i ? { ...x, heading: v } : x)); }} /> : l.heading}</Table.Td>
                <Table.Td>{draft
                  ? <Select size="xs" allowDeselect={false} value={l.keyId} data={activeKeys.map((k) => ({ value: k.id, label: `${k.code} — ${k.name}` }))} onChange={(v) => v && setLines((ls) => ls.map((x, j) => j === i ? { ...x, keyId: v } : x))} />
                  : keys.find((k) => k.id === l.keyId)?.code}</Table.Td>
                <Table.Td ta="right">{draft
                  ? <NumberInput size="xs" min={0} decimalScale={2} thousandSeparator="," value={l.amount} onChange={(v) => setLines((ls) => ls.map((x, j) => j === i ? { ...x, amount: v } : x))} />
                  : formatRs(toCents(l.amount))}</Table.Td>
                {draft && <Table.Td><ActionIcon variant="subtle" color="red" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label="remove">✕</ActionIcon></Table.Td>}
              </Table.Tr>
            ))}
            {draft && (
              <Table.Tr><Table.Td colSpan={4}>
                <Button size="xs" variant="light" onClick={() => setLines((ls) => [...ls, { heading: '', keyId: general?.id ?? '', amount: 0 }])}>{t('finance.addLine')}</Button>
              </Table.Td></Table.Tr>
            )}
          </Table.Tbody>
          <Table.Tfoot>
            <Table.Tr><Table.Th colSpan={2}>{t('finance.operatingTotal')}</Table.Th><Table.Th ta="right">{formatRs(operating)}</Table.Th>{draft && <Table.Th />}</Table.Tr>
            <Table.Tr>
              <Table.Th colSpan={2}>
                {t('finance.reserve')}
                <Text size="xs" c={reserveLow ? 'red' : 'dimmed'} fw={400}>{t('finance.reserveMin', { amount: formatRs(minReserve) })}</Text>
              </Table.Th>
              <Table.Th ta="right">{draft ? (
                <Group gap={4} justify="flex-end" wrap="nowrap">
                  <Button size="compact-xs" variant="subtle" onClick={() => setReserve(toRupees(minReserve))}>5%</Button>
                  <NumberInput size="xs" w={140} min={0} decimalScale={2} thousandSeparator="," value={reserve} onChange={setReserve} error={reserveLow} />
                </Group>
              ) : formatRs(toCents(reserve))}</Table.Th>
              {draft && <Table.Th />}
            </Table.Tr>
            <Table.Tr><Table.Th colSpan={2}>{t('finance.totalToCall')}</Table.Th><Table.Th ta="right">{formatRs(operating + toCents(reserve))}</Table.Th>{draft && <Table.Th />}</Table.Tr>
          </Table.Tfoot>
        </Table>
        {draft && (
          <Select mt="sm" w={260} label={t('finance.schedule')} allowDeselect={false} value={schedule} onChange={(v) => setSchedule(v ?? 'quarterly')}
            data={['quarterly', 'monthly', 'half_yearly', 'yearly'].map((s) => ({ value: s, label: t(`finance.schedules.${s}`) }))} />
        )}
      </Card>

      <Card withBorder>
        <Title order={5} mb="xs">{t('finance.schedulePeriods')}</Title>
        {b.status !== 'approved' && <Text size="sm" c="dimmed" mb="xs">{t('finance.approveFirst')}</Text>}
        <Table fz="sm">
          <Table.Thead><Table.Tr><Table.Th>{t('finance.period')}</Table.Th><Table.Th>{t('finance.dueDate')}</Table.Th><Table.Th>{t('finance.call')}</Table.Th><Table.Th /></Table.Tr></Table.Thead>
          <Table.Tbody>
            {q.data.periods.map((p) => (
              <Table.Tr key={p.index}>
                <Table.Td>{p.label} <Text span size="xs" c="dimmed">({fmtDate(p.start)} – {fmtDate(p.end)})</Text></Table.Td>
                <Table.Td>{fmtDate(p.due)}</Table.Td>
                <Table.Td>{p.call ? <Group gap="xs"><Badge color={STATUS_COLOR[p.call.status]} variant="light">{t(`finance.status.${p.call.status}`)}</Badge><Text size="sm">#{p.call.number} · {formatRs(p.call.totalCents)}</Text></Group> : '—'}</Table.Td>
                <Table.Td ta="right">
                  {p.call
                    ? <Button size="xs" variant="light" onClick={() => onOpenCall(p.call!.id)}>{t('finance.open')}</Button>
                    : canEdit && b.status === 'approved' && <Button size="xs" loading={prepare.isPending && prepare.variables === p.index} onClick={() => prepare.mutate(p.index)}>{t('finance.prepare')}</Button>}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        {prepare.error instanceof ApiError && prepare.error.code === 'keys_not_balanced' && (
          <Alert color="orange" mt="sm">{t('finance.keysNotBalanced', { keys: ((prepare.error.data.keys as string[]) ?? []).join(', ') })}</Alert>
        )}
        {prepare.error && !(prepare.error instanceof ApiError && prepare.error.code === 'keys_not_balanced') && <Text c="red" size="sm" mt="xs">{errorText(prepare.error)}</Text>}
      </Card>
      {(b.status === 'approved' || b.status === 'closed') && q.data.periods.some((p) => p.call?.status === 'issued') && (
        <YearEndCard propertyId={propertyId} budgetId={budgetId} budgetStatus={b.status} budgetLines={q.data.lines} keys={keys} canEdit={canEdit} onChanged={refresh} />
      )}
      {approving && <ApproveModal propertyId={propertyId} budgetId={budgetId} onClose={() => setApproving(false)} onDone={() => { setApproving(false); refresh(); }} beforeApprove={() => save.mutateAsync()} />}
    </Stack>
  );
}

function ApproveModal({ propertyId, budgetId, onClose, onDone, beforeApprove }: { propertyId: string; budgetId: string; onClose: () => void; onDone: () => void; beforeApprove: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const approve = useMutation({
    mutationFn: async () => { await beforeApprove(); return api.post(`/api/t/properties/${propertyId}/budgets/${budgetId}/approve`, { approvedAt: date, approvalNote: note || undefined }); },
    onSuccess: onDone,
  });
  return (
    <Modal opened onClose={onClose} title={t('finance.approveTitle')}>
      <Stack>
        <Text size="sm">{t('finance.approveText')}</Text>
        <ErrorAlert error={approve.error} />
        <TextInput type="date" label={t('finance.agmDate')} value={date} onChange={(e) => setDate(e.currentTarget.value)} required />
        <TextInput label={t('finance.agmNote')} placeholder={t('finance.agmNotePlaceholder')} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
          <Button loading={approve.isPending} onClick={() => approve.mutate()}>{t('finance.approve')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

interface CallRow { id: string; number: number; title: string; due_date: string; status: string; total_cents: number; notices: number }

function CallsList({ propertyId, onOpen }: { propertyId: string; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['calls', propertyId], queryFn: () => api.get<CallRow[]>(`/api/t/properties/${propertyId}/calls`) });
  if (!q.data?.length) return null;
  return (
    <Card withBorder>
      <Title order={5} mb="xs">{t('finance.allCalls')}</Title>
      <Table fz="sm" highlightOnHover>
        <Table.Thead><Table.Tr><Table.Th>#</Table.Th><Table.Th>{t('finance.call')}</Table.Th><Table.Th>{t('finance.dueDate')}</Table.Th><Table.Th ta="right">{t('finance.notices')}</Table.Th><Table.Th ta="right">{t('finance.total')}</Table.Th><Table.Th>{t('common.status')}</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>
          {q.data.map((c) => (
            <Table.Tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => onOpen(c.id)}>
              <Table.Td>{c.number}</Table.Td><Table.Td>{c.title}</Table.Td><Table.Td>{fmtDate(c.due_date)}</Table.Td>
              <Table.Td ta="right">{c.notices}</Table.Td><Table.Td ta="right">{formatRs(c.total_cents)}</Table.Td>
              <Table.Td><Badge color={STATUS_COLOR[c.status]} variant="light">{t(`finance.status.${c.status}`)}</Badge></Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Card>
  );
}

interface CallDetail {
  call: { id: string; number: number; title: string; periodStart: string | null; periodEnd: string | null; dueDate: string; status: string; totalCents: number; issuedAt: string | null; cancelReason: string | null };
  byKey: { code: string; name: string; component: string; amount: number }[];
  notices: { id: string; unit_id: string; ref: string; amount_cents: number; payment_reference: string; resident_name: string | null; email: string | null; emailed_at: string | null }[];
}

function CallDrawer({ propertyId, callId, canEdit, onClose }: { propertyId: string; callId: string; canEdit: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const q = useQuery({ queryKey: ['call', callId], queryFn: () => api.get<CallDetail>(`/api/t/properties/${propertyId}/calls/${callId}`) });
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const refresh = () => ['call', 'calls', 'budget', 'budgets', 'accounts'].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
  const issue = useMutation({
    mutationFn: () => api.post<{ notices: number; emailed: number }>(`/api/t/properties/${propertyId}/calls/${callId}/issue`),
    onSuccess: (r) => { notify.ok(t('finance.issued', { notices: r.notices, emailed: r.emailed })); refresh(); },
    onError: notify.error,
  });
  const remove = useMutation({ mutationFn: () => api.del(`/api/t/properties/${propertyId}/calls/${callId}`), onSuccess: () => { refresh(); onClose(); }, onError: notify.error });
  const cancel = useMutation({
    mutationFn: () => api.post(`/api/t/properties/${propertyId}/calls/${callId}/cancel`, { reason }),
    onSuccess: () => { setCancelling(false); refresh(); }, onError: notify.error,
  });
  const c = q.data?.call;
  return (
    <Drawer opened onClose={onClose} position="right" size="xl" title={c ? `${t('finance.call')} #${c.number} — ${c.title}` : ''}>
      {!q.data ? <PageLoader /> : (
        <Stack>
          <Group>
            <Badge color={STATUS_COLOR[c!.status]} variant="light" size="lg">{t(`finance.status.${c!.status}`)}</Badge>
            <Text size="sm">{t('finance.dueDate')}: <b>{fmtDate(c!.dueDate)}</b></Text>
            <Text size="sm">{t('finance.total')}: <b>{formatRs(c!.totalCents)}</b></Text>
          </Group>
          {c!.status === 'draft' && <Alert variant="light">{t('finance.draftInfo')}</Alert>}
          {c!.status === 'cancelled' && <Alert color="red" variant="light">{t('finance.cancelledInfo', { reason: c!.cancelReason })}</Alert>}
          {canEdit && c!.status === 'draft' && (
            <Group>
              <Button loading={issue.isPending} onClick={() => { if (confirm(t('finance.issueConfirm', { count: q.data!.notices.length }))) issue.mutate(); }}>{t('finance.issue')}</Button>
              <Button variant="subtle" color="red" loading={remove.isPending} onClick={() => remove.mutate()}>{t('finance.deleteDraft')}</Button>
            </Group>
          )}
          {canEdit && c!.status === 'issued' && <Group><Button variant="subtle" color="red" onClick={() => setCancelling(true)}>{t('finance.cancelCall')}</Button></Group>}
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            {q.data.byKey.map((k) => (
              <Group key={`${k.code}-${k.component}`} justify="space-between">
                <Text size="sm">{k.component === 'reserve' ? t('finance.reserve') : `${k.code} — ${k.name}`}</Text>
                <Text size="sm" fw={500}>{formatRs(k.amount)}</Text>
              </Group>
            ))}
          </SimpleGrid>
          <Table fz="sm" striped>
            <Table.Thead><Table.Tr><Table.Th>{t('property.unitRef')}</Table.Th><Table.Th>{t('residents.resident')}</Table.Th><Table.Th>{t('finance.reference')}</Table.Th><Table.Th ta="right">{t('finance.amount')}</Table.Th><Table.Th>PDF</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {q.data.notices.map((n) => (
                <Table.Tr key={n.id}>
                  <Table.Td fw={500}>{n.ref}</Table.Td>
                  <Table.Td>{n.resident_name ?? '—'}{n.emailed_at && <Text size="xs" c="teal">✓ {t('finance.emailed')}</Text>}{!n.email && <Text size="xs" c="orange">{t('finance.noEmail')}</Text>}</Table.Td>
                  <Table.Td ff="monospace">{n.payment_reference}</Table.Td>
                  <Table.Td ta="right">{formatRs(n.amount_cents)}</Table.Td>
                  <Table.Td><Anchor size="sm" href={`/api/t/properties/${propertyId}/notices/${n.id}/pdf`} target="_blank">PDF</Anchor></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Stack>
      )}
      <Modal opened={cancelling} onClose={() => setCancelling(false)} title={t('finance.cancelCall')}>
        <Stack>
          <Text size="sm">{t('finance.cancelText')}</Text>
          <Textarea label={t('finance.reason')} required minLength={5} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setCancelling(false)}>{t('common.cancel')}</Button>
            <Button color="red" disabled={reason.trim().length < 5} loading={cancel.isPending} onClick={() => cancel.mutate()}>{t('finance.cancelCall')}</Button>
          </Group>
        </Stack>
      </Modal>
    </Drawer>
  );
}

// ------------------------------------------------------------------ owner accounts tab
interface AccountRow { unit_id: string; ref: string; full_name: string | null; balance_cents: number; charged_cents: number }
interface Entry { id: string; entry_date: string; kind: string; component: string | null; description: string; amount_cents: number; balance_cents: number; payment_reference: string | null; notice_id: string | null }

export function AccountsTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['accounts', propertyId], queryFn: () => api.get<AccountRow[]>(`/api/t/properties/${propertyId}/accounts`) });
  const [open, setOpen] = useState<AccountRow | null>(null);
  if (q.isLoading) return <PageLoader />;
  const total = (q.data ?? []).reduce((s, r) => s + r.balance_cents, 0);
  return (
    <Stack maw={860}>
      <Text size="sm" c="dimmed">{t('accounts.help')}</Text>
      <Table striped highlightOnHover fz="sm">
        <Table.Thead><Table.Tr><Table.Th>{t('property.unitRef')}</Table.Th><Table.Th>{t('residents.resident')}</Table.Th><Table.Th ta="right">{t('accounts.charged')}</Table.Th><Table.Th ta="right">{t('accounts.balance')}</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>
          {(q.data ?? []).map((r) => (
            <Table.Tr key={r.unit_id} style={{ cursor: 'pointer' }} onClick={() => setOpen(r)}>
              <Table.Td fw={500}>{r.ref}</Table.Td><Table.Td>{r.full_name ?? '—'}</Table.Td>
              <Table.Td ta="right">{formatRs(r.charged_cents)}</Table.Td>
              <Table.Td ta="right" c={r.balance_cents > 0 ? 'orange' : r.balance_cents < 0 ? 'teal' : undefined} fw={500}>{formatRs(r.balance_cents)}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
        <Table.Tfoot><Table.Tr><Table.Th colSpan={3}>{t('accounts.totalDue')}</Table.Th><Table.Th ta="right">{formatRs(total)}</Table.Th></Table.Tr></Table.Tfoot>
      </Table>
      <EtatsDatesCard propertyId={propertyId} canEdit={canEdit} />
      <TransfersCard propertyId={propertyId} canEdit={canEdit} />
      {open && <StatementDrawer propertyId={propertyId} account={open} canEdit={canEdit} onClose={() => setOpen(null)} />}
    </Stack>
  );
}

function StatementDrawer({ propertyId, account, canEdit, onClose }: { propertyId: string; account: AccountRow; canEdit: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['statement', account.unit_id], queryFn: () => api.get<{ entries: Entry[] }>(`/api/t/properties/${propertyId}/accounts/${account.unit_id}`) });
  const [opening, setOpening] = useState<number | string>('');
  const [openingDate, setOpeningDate] = useState(new Date().toISOString().slice(0, 10));
  const addOpening = useMutation({
    mutationFn: () => api.post(`/api/t/properties/${propertyId}/accounts/${account.unit_id}/opening`, { amountCents: toCents(opening), date: openingDate }),
    onSuccess: () => { setOpening(''); void qc.invalidateQueries({ queryKey: ['statement', account.unit_id] }); void qc.invalidateQueries({ queryKey: ['accounts', propertyId] }); },
  });
  const hasOpening = q.data?.entries.some((e) => e.kind === 'opening');
  const [selling, setSelling] = useState(false);
  const [etat, setEtat] = useState(false);
  const afterTransfer = () => {
    setSelling(false);
    for (const k of ['statement', 'accounts', 'transfers', 'residents', 'payments', 'arrears']) void qc.invalidateQueries({ queryKey: [k] });
  };
  return (
    <Drawer opened onClose={onClose} position="right" size="xl" title={`${t('accounts.statement')} — ${account.ref}${account.full_name ? ` · ${account.full_name}` : ''}`}>
      {!q.data ? <PageLoader /> : (
        <Stack>
          {canEdit && (
            <Group justify="flex-end">
              <Button size="xs" variant="default" onClick={() => setEtat(true)}>{t('etat.button')}</Button>
              <Button size="xs" variant="light" onClick={() => setSelling(true)}>{t('transfer.button')}</Button>
            </Group>
          )}
          {etat && <EtatDateModal propertyId={propertyId} unitId={account.unit_id} unitRef={account.ref} onClose={() => setEtat(false)} />}
          {selling && <TransferModal propertyId={propertyId} unitId={account.unit_id} onClose={() => setSelling(false)} onDone={afterTransfer} />}
          <StatementTable entries={q.data.entries} />
          {canEdit && !hasOpening && (
            <Card withBorder>
              <Text size="sm" fw={600}>{t('accounts.opening')}</Text>
              <Text size="xs" c="dimmed" mb="xs">{t('accounts.openingHelp')}</Text>
              <ErrorAlert error={addOpening.error} />
              <Group align="flex-end">
                <NumberInput label={t('finance.amount')} decimalScale={2} thousandSeparator="," value={opening} onChange={setOpening} w={180} />
                <TextInput type="date" label={t('accounts.date')} value={openingDate} onChange={(e) => setOpeningDate(e.currentTarget.value)} />
                <Button disabled={!opening || Number(opening) === 0} loading={addOpening.isPending} onClick={() => addOpening.mutate()}>{t('common.save')}</Button>
              </Group>
            </Card>
          )}
        </Stack>
      )}
    </Drawer>
  );
}

export function StatementTable({ entries, newestFirst = false }: { entries: Entry[]; newestFirst?: boolean }) {
  const { t } = useTranslation();
  if (!entries.length) return <Text c="dimmed" size="sm">{t('accounts.noEntries')}</Text>;
  const rows = newestFirst ? entries : entries;
  return (
    <Table fz="sm" striped>
      <Table.Thead><Table.Tr><Table.Th>{t('accounts.date')}</Table.Th><Table.Th>{t('accounts.description')}</Table.Th><Table.Th ta="right">{t('accounts.debit')}</Table.Th><Table.Th ta="right">{t('accounts.credit')}</Table.Th><Table.Th ta="right">{t('accounts.balance')}</Table.Th></Table.Tr></Table.Thead>
      <Table.Tbody>
        {rows.map((e) => (
          <Table.Tr key={e.id}>
            <Table.Td>{fmtDate(e.entry_date)}</Table.Td>
            <Table.Td>{e.description}{e.payment_reference && <Text size="xs" c="dimmed" ff="monospace">{e.payment_reference}</Text>}</Table.Td>
            <Table.Td ta="right">{e.amount_cents > 0 ? formatRs(e.amount_cents) : ''}</Table.Td>
            <Table.Td ta="right">{e.amount_cents < 0 ? formatRs(-e.amount_cents) : ''}</Table.Td>
            <Table.Td ta="right" fw={500}>{formatRs(e.balance_cents)}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

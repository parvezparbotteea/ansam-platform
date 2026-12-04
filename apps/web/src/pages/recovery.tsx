import {
  Alert, Anchor, Badge, Button, Card, Checkbox, Drawer, Group, Modal, NumberInput, SegmentedControl, Select, SimpleGrid, Stack, Table, Text, Textarea, TextInput, Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, formatDate, formatRs } from '../api';
import { ErrorAlert, PageLoader, useNotify } from '../ui';
import { fmtDate } from './finance';

const toCents = (v: number | string) => Math.round(Number(v || 0) * 100);
const today = () => new Date().toISOString().slice(0, 10);
const RECOVERY_KEYS = ['arrears', 'recovery', 'statement', 'accounts', 'arrears-alert', 'interest-runs', 'etats-dates', 'dashboard'];
function useRefresh() {
  const qc = useQueryClient();
  return () => { for (const k of RECOVERY_KEYS) void qc.invalidateQueries({ queryKey: [k] }); };
}

export interface RecoveryState {
  reminderLevel: number;
  demand: { id: string; number: number; status: 'open' | 'lawyer'; issuedOn: string; deadlineOn: string; remainingCents: number } | null;
  plan: { id: string; late: boolean; lateDays: number; remainingCents: number } | null;
  next: 'reminder' | 'formal_demand' | 'lawyer' | null;
}

/** Stage of an account in the arrears list. */
export function RecoveryBadges({ r }: { r: RecoveryState | null }) {
  const { t } = useTranslation();
  if (!r) return null;
  return (
    <Group gap={4}>
      {r.reminderLevel > 0 && !r.demand && <Badge size="sm" variant="light" color="yellow">{t('recovery.reminderN', { n: r.reminderLevel })}</Badge>}
      {r.demand && <Badge size="sm" variant="light" color={r.demand.status === 'lawyer' ? 'red' : 'orange'}>{r.demand.status === 'lawyer' ? t('recovery.atLawyer') : t('recovery.demandN', { n: r.demand.number })}</Badge>}
      {r.plan && <Badge size="sm" variant="light" color={r.plan.late ? 'red' : 'teal'}>{r.plan.late ? t('recovery.planLate', { n: r.plan.lateDays }) : t('recovery.planOk')}</Badge>}
      {r.next && <Badge size="sm" variant="outline" color="gray">{t(`recovery.next.${r.next}`)}</Badge>}
    </Group>
  );
}

// ---------------------------------------------------------------- 25 % alert (art. 664-104)
interface AlertInfo { pct: number; level: 'ok' | 'warning' | 'critical'; overdueCents: number; calledCents: number; warningPct: number }
export function ArrearsAlertBanner({ propertyId }: { propertyId: string }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['arrears-alert', propertyId], queryFn: () => api.get<AlertInfo>(`/api/t/properties/${propertyId}/arrears-alert`) });
  const a = q.data;
  if (!a) return null;
  const color = a.level === 'critical' ? 'red' : a.level === 'warning' ? 'orange' : 'teal';
  return (
    <Alert color={color} variant="light" title={t(`recovery.alert.${a.level}`, { pct: a.pct.toFixed(1) })}>
      <Text size="sm">{t('recovery.alert.detail', { overdue: formatRs(a.overdueCents), called: formatRs(a.calledCents), warning: a.warningPct })}</Text>
    </Alert>
  );
}

// ---------------------------------------------------------------- settings (from the règlement / AGM)
interface Settings { interestRateBp: number; interestFrom: 'formal_demand' | 'due_date'; interestGraceDays: number; demandDeadlineDays: number; demandFeeCents: number; demandAfterDays: number; arrearsWarningPct: number }
export function RecoverySettingsModal({ propertyId, onClose }: { propertyId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['recovery-settings', propertyId], queryFn: () => api.get<Settings>(`/api/t/properties/${propertyId}/recovery-settings`) });
  return (
    <Modal opened onClose={onClose} size="lg" title={t('recovery.settings')}>
      {q.data ? <SettingsForm propertyId={propertyId} s={q.data} onClose={onClose} /> : <PageLoader />}
    </Modal>
  );
}
function SettingsForm({ propertyId, s, onClose }: { propertyId: string; s: Settings; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const refresh = useRefresh();
  const [rate, setRate] = useState<number | string>(s.interestRateBp / 100);
  const [from, setFrom] = useState(s.interestFrom);
  const [grace, setGrace] = useState<number | string>(s.interestGraceDays);
  const [deadline, setDeadline] = useState<number | string>(s.demandDeadlineDays);
  const [fee, setFee] = useState<number | string>(s.demandFeeCents / 100);
  const [after, setAfter] = useState<number | string>(s.demandAfterDays);
  const [warn, setWarn] = useState<number | string>(s.arrearsWarningPct);
  const save = useMutation({
    mutationFn: () => api.put(`/api/t/properties/${propertyId}/recovery-settings`, {
      interestRateBp: Math.round(Number(rate || 0) * 100), interestFrom: from, interestGraceDays: Number(grace || 0), demandDeadlineDays: Number(deadline || 15),
      demandFeeCents: toCents(fee), demandAfterDays: Number(after || 60), arrearsWarningPct: Number(warn || 20),
    }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['recovery-settings', propertyId] }); refresh(); onClose(); },
  });
  return (
    <Stack>
      <Text size="sm" c="dimmed">{t('recovery.settingsHelp')}</Text>
      <Title order={6}>{t('recovery.interest')}</Title>
      <SimpleGrid cols={2}>
        <NumberInput label={t('recovery.rate')} description={t('recovery.rateHelp')} suffix=" %" decimalScale={2} min={0} max={50} value={rate} onChange={setRate} />
        <Select label={t('recovery.from')} value={from} onChange={(v) => v && setFrom(v as Settings['interestFrom'])} allowDeselect={false}
          data={[{ value: 'formal_demand', label: t('recovery.fromDemand') }, { value: 'due_date', label: t('recovery.fromDue') }]} />
      </SimpleGrid>
      {from === 'due_date' && <NumberInput label={t('recovery.grace')} min={0} max={365} value={grace} onChange={setGrace} w={220} />}
      <Title order={6}>{t('recovery.demand')}</Title>
      <SimpleGrid cols={3}>
        <NumberInput label={t('recovery.after')} description={t('recovery.afterHelp')} min={1} max={365} value={after} onChange={setAfter} />
        <NumberInput label={t('recovery.deadlineDays')} min={1} max={90} value={deadline} onChange={setDeadline} />
        <NumberInput label={t('recovery.fee')} description={t('recovery.feeHelp')} decimalScale={2} min={0} thousandSeparator="," value={fee} onChange={setFee} />
      </SimpleGrid>
      <Title order={6}>{t('recovery.alertTitle')}</Title>
      <NumberInput label={t('recovery.warnPct')} description={t('recovery.warnHelp')} suffix=" %" min={1} max={25} value={warn} onChange={setWarn} w={260} />
      <ErrorAlert error={save.error} />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
        <Button loading={save.isPending} onClick={() => save.mutate()}>{t('common.save')}</Button>
      </Group>
    </Stack>
  );
}

// ---------------------------------------------------------------- late interest (ARR-03)
interface InterestPreview { asOf: string; rateBp: number; totalCents: number; accounts: { unitId: string; ref: string; interestCents: number; lines: { description: string; from: string; to: string; interest: number }[] }[] }
interface InterestRun { id: string; as_of: string; rate_bp: number; total_cents: number; accounts: number; status: 'posted' | 'cancelled'; posted_at: string; cancel_reason: string | null; posted_by_name: string | null }
export function InterestModal({ propertyId, canPost, onClose }: { propertyId: string; canPost: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const refresh = useRefresh();
  const [asOf, setAsOf] = useState(today());
  const preview = useQuery({
    queryKey: ['interest-preview', propertyId, asOf], queryFn: () => api.get<InterestPreview>(`/api/t/properties/${propertyId}/interest/preview?asOf=${asOf}`),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(asOf), retry: false,
  });
  const runs = useQuery({ queryKey: ['interest-runs', propertyId], queryFn: () => api.get<InterestRun[]>(`/api/t/properties/${propertyId}/interest-runs`) });
  const post = useMutation({
    mutationFn: () => api.post<{ totalCents: number; accounts: number }>(`/api/t/properties/${propertyId}/interest`, { asOf }),
    onSuccess: (r) => { notify.ok(t('recovery.interestPosted', { total: formatRs(r.totalCents), n: r.accounts })); refresh(); void preview.refetch(); },
  });
  const cancel = useMutation({
    mutationFn: (id: string) => {
      const reason = prompt(t('recovery.cancelReason')) ?? '';
      if (reason.trim().length < 5) throw new Error(t('recovery.reasonTooShort'));
      return api.post(`/api/t/properties/${propertyId}/interest-runs/${id}/cancel`, { reason });
    },
    onSuccess: () => { refresh(); void preview.refetch(); }, onError: notify.error,
  });
  const p = preview.data;
  return (
    <Modal opened onClose={onClose} size="xl" title={t('recovery.interestTitle')}>
      <Stack>
        <Text size="sm" c="dimmed">{t('recovery.interestHelp')}</Text>
        <TextInput type="date" label={t('recovery.asOf')} max={today()} value={asOf} onChange={(e) => setAsOf(e.currentTarget.value)} w={200} />
        <ErrorAlert error={preview.error} />
        {preview.isLoading ? <PageLoader /> : p && (
          p.accounts.length === 0 ? <Text size="sm" c="dimmed">{t('recovery.noInterest')}</Text> : (
            <Table fz="sm" striped>
              <Table.Thead><Table.Tr><Table.Th>{t('property.unitRef')}</Table.Th><Table.Th>{t('recovery.detail')}</Table.Th><Table.Th ta="right">{t('recovery.interest')}</Table.Th></Table.Tr></Table.Thead>
              <Table.Tbody>
                {p.accounts.map((a) => (
                  <Table.Tr key={a.unitId}>
                    <Table.Td fw={500}>{a.ref}</Table.Td>
                    <Table.Td>{a.lines.map((l, i) => <Text key={i} size="xs" c="dimmed">{l.description} · {fmtDate(l.from)} → {fmtDate(l.to)} · {formatRs(l.interest)}</Text>)}</Table.Td>
                    <Table.Td ta="right">{formatRs(a.interestCents)}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
              <Table.Tfoot><Table.Tr><Table.Th colSpan={2}>{t('common.total')} ({(p.rateBp / 100).toFixed(2)} %)</Table.Th><Table.Th ta="right">{formatRs(p.totalCents)}</Table.Th></Table.Tr></Table.Tfoot>
            </Table>
          )
        )}
        <ErrorAlert error={post.error} />
        {canPost && <Group justify="flex-end"><Button disabled={!p?.totalCents} loading={post.isPending} onClick={() => post.mutate()}>{t('recovery.postInterest')}</Button></Group>}
        {(runs.data ?? []).length > 0 && (
          <>
            <Title order={6}>{t('recovery.runs')}</Title>
            <Table fz="sm">
              <Table.Tbody>
                {(runs.data ?? []).map((r) => (
                  <Table.Tr key={r.id} style={{ opacity: r.status === 'cancelled' ? 0.55 : 1 }}>
                    <Table.Td>{fmtDate(r.as_of)}</Table.Td>
                    <Table.Td>{(r.rate_bp / 100).toFixed(2)} % · {t('recovery.nAccounts', { n: r.accounts })}<Text size="xs" c="dimmed">{r.posted_by_name} · {formatDate(r.posted_at)}{r.cancel_reason ? ` · ${r.cancel_reason}` : ''}</Text></Table.Td>
                    <Table.Td ta="right">{formatRs(r.total_cents)}</Table.Td>
                    <Table.Td ta="right">
                      {r.status === 'cancelled' ? <Badge color="gray" variant="light">{t('recovery.cancelled')}</Badge>
                        : canPost && <Button size="compact-xs" variant="subtle" color="red" loading={cancel.isPending} onClick={() => cancel.mutate(r.id)}>{t('common.cancel')}</Button>}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </>
        )}
      </Stack>
    </Modal>
  );
}

// ---------------------------------------------------------------- one account: reminders, formal demands, payment plans
interface Demand {
  id: string; number: number; issued_on: string; deadline_on: string; amount_cents: number; fee_cents: number; addressee: string; emailed_to: string | null;
  registered_post_ref: string | null; posted_on: string | null; status: 'open' | 'settled' | 'lawyer' | 'withdrawn'; lawyer: string | null; note: string | null; remaining_cents: number;
}
interface Plan {
  id: string; starts_on: string; total_cents: number; status: 'active' | 'completed' | 'broken' | 'cancelled'; note: string | null; close_reason: string | null; freeze_interest: boolean;
  paidCents: number; remainingCents: number; late: boolean; lateDays: number; instalments: { no: number; due_on: string; amount_cents: number; paid: number }[];
}
interface AccountRecovery {
  unit: { id: string; ref: string }; resident: { full_name: string; email: string | null } | null;
  ageing: { overdue: number; notDue: number; credit: number; daysOverdue: number }; state: RecoveryState;
  reminders: { id: string; level: number; overdue_cents: number; sent_to: string | null; created_at: string }[]; demands: Demand[]; plans: Plan[]; interestCents: number;
}
const DEMAND_COLOR = { open: 'orange', lawyer: 'red', settled: 'teal', withdrawn: 'gray' } as const;
const PLAN_COLOR = { active: 'blue', completed: 'teal', broken: 'red', cancelled: 'gray' } as const;

export function RecoveryDrawer({ propertyId, unitId, canEdit, onClose }: { propertyId: string; unitId: string; canEdit: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ['recovery', unitId], queryFn: () => api.get<AccountRecovery>(`/api/t/properties/${propertyId}/units/${unitId}/recovery`) });
  const [demanding, setDemanding] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [editing, setEditing] = useState<Demand | null>(null);
  const closePlan = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'broken' | 'cancelled' }) => {
      const reason = prompt(t('recovery.closeReason')) ?? '';
      if (reason.trim().length < 3) throw new Error(t('recovery.reasonTooShort'));
      return api.patch(`/api/t/properties/${propertyId}/payment-plans/${id}`, { status, reason });
    },
    onSuccess: refresh, onError: notify.error,
  });
  const d = q.data;
  return (
    <Drawer opened onClose={onClose} position="right" size="xl" title={d ? `${t('recovery.title')} — ${d.unit.ref}${d.resident ? ` · ${d.resident.full_name}` : ''}` : t('recovery.title')}>
      {!d ? <PageLoader /> : (
        <Stack>
          <SimpleGrid cols={4}>
            <Stat label={t('arrears.overdue')} value={formatRs(d.ageing.overdue)} color={d.ageing.overdue > 0 ? 'orange' : undefined} />
            <Stat label={t('recovery.daysLate')} value={String(d.ageing.daysOverdue)} />
            <Stat label={t('arrears.notDue')} value={formatRs(d.ageing.notDue)} />
            <Stat label={t('recovery.interestCharged')} value={formatRs(d.interestCents)} />
          </SimpleGrid>
          <Group justify="space-between">
            <RecoveryBadges r={d.state} />
            {canEdit && (
              <Group gap="xs">
                <Button size="xs" variant="light" color="orange" disabled={d.ageing.overdue <= 0 || d.state.demand?.status === 'open'} onClick={() => setDemanding(true)}>{t('recovery.newDemand')}</Button>
                <Button size="xs" variant="light" disabled={!!d.plans.find((p) => p.status === 'active') || d.ageing.overdue + d.ageing.notDue <= 0} onClick={() => setPlanning(true)}>{t('recovery.newPlan')}</Button>
              </Group>
            )}
          </Group>

          <Card withBorder>
            <Title order={6} mb="xs">{t('recovery.demands')}</Title>
            {d.demands.length === 0 ? <Text size="sm" c="dimmed">{t('common.none')}</Text> : (
              <Table fz="sm">
                <Table.Tbody>
                  {d.demands.map((m) => (
                    <Table.Tr key={m.id}>
                      <Table.Td>
                        <Text size="sm" fw={500}>{t('recovery.demandN', { n: m.number })} · {fmtDate(m.issued_on)}</Text>
                        <Text size="xs" c="dimmed">
                          {t('recovery.deadline')} {fmtDate(m.deadline_on)}{m.emailed_to ? ` · ${t('recovery.emailedTo', { email: m.emailed_to })}` : ''}
                          {m.registered_post_ref ? ` · ${t('recovery.registered', { ref: m.registered_post_ref })}` : ''}{m.lawyer ? ` · ${m.lawyer}` : ''}
                        </Text>
                        {m.note && <Text size="xs" c="dimmed">{m.note}</Text>}
                      </Table.Td>
                      <Table.Td ta="right">{formatRs(m.amount_cents + m.fee_cents)}{['open', 'lawyer'].includes(m.status) && <Text size="xs" c="orange">{t('recovery.left', { amount: formatRs(m.remaining_cents) })}</Text>}</Table.Td>
                      <Table.Td><Badge variant="light" color={DEMAND_COLOR[m.status]}>{t(`recovery.demandStatus.${m.status}`)}</Badge></Table.Td>
                      <Table.Td ta="right">
                        <Group gap={4} justify="flex-end" wrap="nowrap">
                          <Anchor size="sm" href={`/api/t/properties/${propertyId}/formal-demands/${m.id}/pdf`} target="_blank">PDF</Anchor>
                          {canEdit && <Button size="compact-xs" variant="subtle" onClick={() => setEditing(m)}>{t('common.edit')}</Button>}
                        </Group>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            )}
          </Card>

          <Card withBorder>
            <Title order={6} mb="xs">{t('recovery.plans')}</Title>
            {d.plans.length === 0 ? <Text size="sm" c="dimmed">{t('common.none')}</Text> : d.plans.map((p) => (
              <Stack key={p.id} gap={4} mb="sm">
                <Group justify="space-between">
                  <Text size="sm" fw={500}>{t('recovery.planOf', { total: formatRs(p.total_cents), n: p.instalments.length, date: fmtDate(p.starts_on) })}</Text>
                  <Group gap={4}>
                    <Badge variant="light" color={p.status === 'active' && p.late ? 'red' : PLAN_COLOR[p.status]}>{p.status === 'active' && p.late ? t('recovery.planLate', { n: p.lateDays }) : t(`recovery.planStatus.${p.status}`)}</Badge>
                    {canEdit && p.status === 'active' && (
                      <>
                        <Button size="compact-xs" variant="subtle" color="red" onClick={() => closePlan.mutate({ id: p.id, status: 'broken' })}>{t('recovery.markBroken')}</Button>
                        <Button size="compact-xs" variant="subtle" color="gray" onClick={() => closePlan.mutate({ id: p.id, status: 'cancelled' })}>{t('common.cancel')}</Button>
                      </>
                    )}
                  </Group>
                </Group>
                <Text size="xs" c="dimmed">{t('recovery.planPaid', { paid: formatRs(p.paidCents), left: formatRs(p.remainingCents) })}{p.freeze_interest ? ` · ${t('recovery.frozen')}` : ''}{p.note ? ` · ${p.note}` : ''}{p.close_reason ? ` · ${p.close_reason}` : ''}</Text>
                {p.status === 'active' && <InstalmentsTable rows={p.instalments} />}
              </Stack>
            ))}
          </Card>

          <Card withBorder>
            <Title order={6} mb="xs">{t('recovery.reminders')}</Title>
            {d.reminders.length === 0 ? <Text size="sm" c="dimmed">{t('common.none')}</Text> : d.reminders.map((r) => (
              <Text key={r.id} size="sm">{formatDate(r.created_at).slice(0, 10)} · {t('recovery.reminderN', { n: r.level })} · {formatRs(r.overdue_cents)}{r.sent_to ? ` · ${r.sent_to}` : ''}</Text>
            ))}
          </Card>

          {demanding && <FormalDemandModal propertyId={propertyId} unitId={unitId} onClose={() => setDemanding(false)} onDone={() => { setDemanding(false); refresh(); }} />}
          {planning && <PaymentPlanModal propertyId={propertyId} unitId={unitId} suggested={d.ageing.overdue + d.ageing.notDue} onClose={() => setPlanning(false)} onDone={() => { setPlanning(false); refresh(); }} />}
          {editing && <DemandEditModal propertyId={propertyId} demand={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); refresh(); }} />}
        </Stack>
      )}
    </Drawer>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <Card withBorder p="xs">
      <Text size="xs" c="dimmed">{label}</Text>
      <Text fw={600} c={color}>{value}</Text>
    </Card>
  );
}

export function InstalmentsTable({ rows }: { rows: { no: number; due_on: string; amount_cents: number; paid: number }[] }) {
  const { t } = useTranslation();
  const now = today();
  return (
    <Table fz="xs" withTableBorder>
      <Table.Thead><Table.Tr><Table.Th>#</Table.Th><Table.Th>{t('recovery.dueOn')}</Table.Th><Table.Th ta="right">{t('finance.amount')}</Table.Th><Table.Th ta="right">{t('recovery.paid')}</Table.Th></Table.Tr></Table.Thead>
      <Table.Tbody>
        {rows.map((i) => (
          <Table.Tr key={i.no} c={i.paid < i.amount_cents && i.due_on < now ? 'red' : undefined}>
            <Table.Td>{i.no}</Table.Td><Table.Td>{fmtDate(i.due_on)}</Table.Td><Table.Td ta="right">{formatRs(i.amount_cents)}</Table.Td>
            <Table.Td ta="right">{i.paid >= i.amount_cents ? '✓' : i.paid > 0 ? formatRs(i.paid) : ''}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

interface DemandPreview { items: { description: string; dueOn: string; amountCents: number }[]; totalCents: number; feeCents: number; deadlineOn: string; interestRateBp: number; addressee: string | null; address: string | null; email: string | null; language: 'en' | 'fr' }
function FormalDemandModal({ propertyId, unitId, onClose, onDone }: { propertyId: string; unitId: string; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['demand-preview', unitId], queryFn: () => api.get<DemandPreview>(`/api/t/properties/${propertyId}/units/${unitId}/formal-demand/preview`) });
  return (
    <Modal opened onClose={onClose} size="lg" title={t('recovery.newDemand')}>
      {q.data ? <DemandForm propertyId={propertyId} unitId={unitId} p={q.data} onClose={onClose} onDone={onDone} /> : <PageLoader />}
    </Modal>
  );
}
function DemandForm({ propertyId, unitId, p, onClose, onDone }: { propertyId: string; unitId: string; p: DemandPreview; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const [addressee, setAddressee] = useState(p.addressee ?? '');
  const [address, setAddress] = useState(p.address ?? '');
  const [language, setLanguage] = useState<'en' | 'fr'>(p.language);
  const [chargeFee, setChargeFee] = useState(p.feeCents > 0);
  const [notifyOwner, setNotifyOwner] = useState(!!p.email);
  const [note, setNote] = useState('');
  const create = useMutation({
    mutationFn: () => api.post<{ id: string; number: number; emailed: boolean }>(`/api/t/properties/${propertyId}/units/${unitId}/formal-demands`, { addressee, address, language, chargeFee, notify: notifyOwner, note }),
    onSuccess: (r) => {
      notify.ok(t('recovery.demandIssued', { n: r.number }) + (r.emailed ? ` ${t('recovery.emailSent')}` : ''));
      window.open(`/api/t/properties/${propertyId}/formal-demands/${r.id}/pdf`, '_blank');
      onDone();
    },
  });
  return (
    <Stack>
      <Text size="sm" c="dimmed">{t('recovery.demandHelp')}</Text>
      <Table fz="sm">
        <Table.Tbody>
          {p.items.map((i, n) => <Table.Tr key={n}><Table.Td>{i.description}</Table.Td><Table.Td>{fmtDate(i.dueOn)}</Table.Td><Table.Td ta="right">{formatRs(i.amountCents)}</Table.Td></Table.Tr>)}
        </Table.Tbody>
        <Table.Tfoot><Table.Tr><Table.Th colSpan={2}>{t('recovery.overdueTotal')}</Table.Th><Table.Th ta="right">{formatRs(p.totalCents)}</Table.Th></Table.Tr></Table.Tfoot>
      </Table>
      <Text size="sm">{t('recovery.deadlineIs', { date: fmtDate(p.deadlineOn) })}{p.interestRateBp > 0 ? ` ${t('recovery.interestRuns', { rate: (p.interestRateBp / 100).toFixed(2) })}` : ''}</Text>
      {p.feeCents > 0 && <Checkbox checked={chargeFee} onChange={(e) => setChargeFee(e.currentTarget.checked)} label={t('recovery.chargeFee', { amount: formatRs(p.feeCents) })} />}
      <TextInput label={t('recovery.addressee')} required value={addressee} onChange={(e) => setAddressee(e.currentTarget.value)} />
      <Textarea label={t('recovery.address')} description={t('recovery.addressHelp')} autosize minRows={2} value={address} onChange={(e) => setAddress(e.currentTarget.value)} />
      <Group>
        <SegmentedControl value={language} onChange={(v) => setLanguage(v as 'en' | 'fr')} data={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
        <Checkbox checked={notifyOwner} disabled={!p.email} onChange={(e) => setNotifyOwner(e.currentTarget.checked)} label={p.email ? t('recovery.emailOwner', { email: p.email }) : t('finance.noEmail')} />
      </Group>
      <Textarea label={t('transfer.note')} autosize minRows={1} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
      <ErrorAlert error={create.error} />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
        <Button color="orange" disabled={addressee.trim().length < 2} loading={create.isPending} onClick={() => create.mutate()}>{t('recovery.issueDemand')}</Button>
      </Group>
    </Stack>
  );
}

function DemandEditModal({ propertyId, demand, onClose, onDone }: { propertyId: string; demand: Demand; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [post, setPost] = useState(demand.registered_post_ref ?? '');
  const [postedOn, setPostedOn] = useState(demand.posted_on ?? '');
  const [status, setStatus] = useState<string>(demand.status);
  const [lawyer, setLawyer] = useState(demand.lawyer ?? '');
  const [note, setNote] = useState(demand.note ?? '');
  const save = useMutation({
    mutationFn: () => api.patch(`/api/t/properties/${propertyId}/formal-demands/${demand.id}`, { registeredPostRef: post, postedOn: postedOn || null, status, lawyer, note }),
    onSuccess: onDone,
  });
  return (
    <Modal opened onClose={onClose} title={t('recovery.demandN', { n: demand.number })}>
      <Stack>
        <Group grow>
          <TextInput label={t('recovery.postRef')} value={post} onChange={(e) => setPost(e.currentTarget.value)} />
          <TextInput type="date" label={t('recovery.postedOn')} value={postedOn} onChange={(e) => setPostedOn(e.currentTarget.value)} />
        </Group>
        <Select label={t('common.status')} value={status} onChange={(v) => v && setStatus(v)} allowDeselect={false}
          data={(['open', 'lawyer', 'settled', 'withdrawn'] as const).map((s) => ({ value: s, label: t(`recovery.demandStatus.${s}`) }))} />
        {status === 'withdrawn' && demand.fee_cents > 0 && <Text size="xs" c="orange">{t('recovery.withdrawFee', { amount: formatRs(demand.fee_cents) })}</Text>}
        {status === 'lawyer' && <TextInput label={t('recovery.lawyer')} value={lawyer} onChange={(e) => setLawyer(e.currentTarget.value)} />}
        <Textarea label={t('transfer.note')} autosize minRows={1} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
        <ErrorAlert error={save.error} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>{t('common.save')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function PaymentPlanModal({ propertyId, unitId, suggested, onClose, onDone }: { propertyId: string; unitId: string; suggested: number; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const nextMonth = (() => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth() + 1, 1)).toISOString().slice(0, 10); })();
  const [total, setTotal] = useState<number | string>(suggested / 100);
  const [n, setN] = useState<number | string>(6);
  const [first, setFirst] = useState(nextMonth);
  const [freeze, setFreeze] = useState(true);
  const [notifyOwner, setNotifyOwner] = useState(true);
  const [note, setNote] = useState('');
  const each = Number(n) > 0 ? toCents(total) / Number(n) : 0;
  const create = useMutation({
    mutationFn: () => api.post<{ emailed: boolean }>(`/api/t/properties/${propertyId}/units/${unitId}/payment-plans`, { totalCents: toCents(total), instalments: Number(n), firstDueOn: first, freezeInterest: freeze, notify: notifyOwner, note }),
    onSuccess: (r) => { notify.ok(t('recovery.planCreated') + (r.emailed ? ` ${t('recovery.emailSent')}` : '')); onDone(); },
  });
  return (
    <Modal opened onClose={onClose} title={t('recovery.newPlan')}>
      <Stack>
        <Text size="sm" c="dimmed">{t('recovery.planHelp')}</Text>
        <NumberInput label={t('recovery.planTotal')} decimalScale={2} thousandSeparator="," min={1} value={total} onChange={setTotal} />
        <Group grow>
          <NumberInput label={t('recovery.instalments')} min={2} max={36} value={n} onChange={setN} />
          <TextInput type="date" label={t('recovery.firstDue')} min={today()} value={first} onChange={(e) => setFirst(e.currentTarget.value)} />
        </Group>
        <Text size="sm">{t('recovery.monthly', { amount: formatRs(Math.floor(each)) })}</Text>
        <Checkbox checked={freeze} onChange={(e) => setFreeze(e.currentTarget.checked)} label={t('recovery.freeze')} />
        <Checkbox checked={notifyOwner} onChange={(e) => setNotifyOwner(e.currentTarget.checked)} label={t('recovery.notifyPlan')} />
        <Textarea label={t('transfer.note')} placeholder={t('recovery.planNotePh')} autosize minRows={1} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
        <ErrorAlert error={create.error} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
          <Button disabled={toCents(total) <= 0 || Number(n) < 2 || first < today()} loading={create.isPending} onClick={() => create.mutate()}>{t('recovery.createPlan')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

// ---------------------------------------------------------------- état daté (ARR-07) and opposition (ARR-08)
interface EtatPreview {
  seller: string | null; language: 'en' | 'fr';
  figures: { owedBySeller: { totalCents: number; overdue: unknown[]; notDue: unknown[] }; owedToSeller: { creditCents: number }; upcoming: { label: string; periodsLeft: number; perPeriod: number; total: number } | null; reserveCents: number; procedures: { demands: unknown[]; plan: unknown } };
}
export function EtatDateModal({ propertyId, unitId, unitRef, onClose }: { propertyId: string; unitId: string; unitRef: string; onClose: () => void }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['etat-preview', unitId], queryFn: () => api.get<EtatPreview>(`/api/t/properties/${propertyId}/units/${unitId}/etat-date/preview`) });
  return (
    <Modal opened onClose={onClose} size="lg" title={t('etat.title', { unit: unitRef })}>
      {q.data ? <EtatForm propertyId={propertyId} unitId={unitId} p={q.data} onClose={onClose} /> : <PageLoader />}
    </Modal>
  );
}
function EtatForm({ propertyId, unitId, p, onClose }: { propertyId: string; unitId: string; p: EtatPreview; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const [requestedBy, setRequestedBy] = useState('');
  const [seller, setSeller] = useState(p.seller ?? '');
  const [buyer, setBuyer] = useState('');
  const [saleDate, setSaleDate] = useState('');
  const [language, setLanguage] = useState<'en' | 'fr'>(p.language);
  const f = p.figures;
  const create = useMutation({
    mutationFn: () => api.post<{ id: string }>(`/api/t/properties/${propertyId}/units/${unitId}/etats-dates`, { requestedBy, sellerName: seller, buyerName: buyer, saleDate: saleDate || null, language }),
    onSuccess: (r) => { window.open(`/api/t/properties/${propertyId}/etats-dates/${r.id}/pdf`, '_blank'); refresh(); onClose(); },
  });
  return (
    <Stack>
      <Text size="sm" c="dimmed">{t('etat.help')}</Text>
      <Table fz="sm">
        <Table.Tbody>
          <Table.Tr><Table.Td>{t('etat.owed')}</Table.Td><Table.Td ta="right" fw={600} c={f.owedBySeller.totalCents > 0 ? 'orange' : undefined}>{formatRs(f.owedBySeller.totalCents)}</Table.Td></Table.Tr>
          <Table.Tr><Table.Td>{t('etat.credit')}</Table.Td><Table.Td ta="right">{formatRs(f.owedToSeller.creditCents)}</Table.Td></Table.Tr>
          <Table.Tr><Table.Td>{t('etat.upcoming')}{f.upcoming && <Text size="xs" c="dimmed">{f.upcoming.periodsLeft} × {formatRs(f.upcoming.perPeriod)} ({f.upcoming.label})</Text>}</Table.Td><Table.Td ta="right">{f.upcoming ? formatRs(f.upcoming.total) : '—'}</Table.Td></Table.Tr>
          <Table.Tr><Table.Td>{t('etat.reserve')}</Table.Td><Table.Td ta="right">{formatRs(f.reserveCents)}</Table.Td></Table.Tr>
          <Table.Tr><Table.Td>{t('etat.procedures')}</Table.Td><Table.Td ta="right">{f.procedures.demands.length + (f.procedures.plan ? 1 : 0) || '—'}</Table.Td></Table.Tr>
        </Table.Tbody>
      </Table>
      <TextInput label={t('etat.requestedBy')} placeholder={t('etat.requestedByPh')} required value={requestedBy} onChange={(e) => setRequestedBy(e.currentTarget.value)} />
      <Group grow>
        <TextInput label={t('transfer.seller')} required value={seller} onChange={(e) => setSeller(e.currentTarget.value)} />
        <TextInput label={t('transfer.buyer')} value={buyer} onChange={(e) => setBuyer(e.currentTarget.value)} />
      </Group>
      <Group grow align="end">
        <TextInput type="date" label={t('etat.saleDate')} value={saleDate} onChange={(e) => setSaleDate(e.currentTarget.value)} />
        <SegmentedControl value={language} onChange={(v) => setLanguage(v as 'en' | 'fr')} data={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
      </Group>
      <ErrorAlert error={create.error} />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
        <Button disabled={requestedBy.trim().length < 2 || seller.trim().length < 2} loading={create.isPending} onClick={() => create.mutate()}>{t('etat.issue')}</Button>
      </Group>
    </Stack>
  );
}

interface EtatRow {
  id: string; number: number; ref: string; as_of: string; requested_by: string; seller_name: string; buyer_name: string | null; sale_date: string | null;
  sale_notified_on: string | null; opposition_deadline: string | null; opposition_on: string | null; opposition_cents: number | null; status: 'issued' | 'opposed' | 'closed'; owed_cents: number;
}
const ETAT_COLOR = { issued: 'blue', opposed: 'orange', closed: 'gray' } as const;
export function EtatsDatesCard({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['etats-dates', propertyId], queryFn: () => api.get<EtatRow[]>(`/api/t/properties/${propertyId}/etats-dates`) });
  const [editing, setEditing] = useState<EtatRow | null>(null);
  const rows = q.data ?? [];
  if (!rows.length) return null;
  const now = today();
  return (
    <Card withBorder>
      <Title order={5} mb="xs">{t('etat.list')}</Title>
      <Table fz="sm" striped>
        <Table.Thead><Table.Tr><Table.Th>#</Table.Th><Table.Th>{t('property.unitRef')}</Table.Th><Table.Th>{t('etat.parties')}</Table.Th><Table.Th ta="right">{t('etat.owed')}</Table.Th><Table.Th>{t('etat.opposition')}</Table.Th><Table.Th /></Table.Tr></Table.Thead>
        <Table.Tbody>
          {rows.map((r) => {
            const urgent = r.status === 'issued' && r.opposition_deadline && !r.opposition_on && r.opposition_deadline >= now;
            return (
              <Table.Tr key={r.id}>
                <Table.Td>{r.number}<Text size="xs" c="dimmed">{fmtDate(r.as_of)}</Text></Table.Td>
                <Table.Td fw={500}>{r.ref}</Table.Td>
                <Table.Td>{r.seller_name} → {r.buyer_name ?? '?'}<Text size="xs" c="dimmed">{r.requested_by}{r.sale_date ? ` · ${t('etat.saleOn', { date: fmtDate(r.sale_date) })}` : ''}</Text></Table.Td>
                <Table.Td ta="right">{formatRs(r.owed_cents)}</Table.Td>
                <Table.Td>
                  <Badge size="sm" variant="light" color={urgent ? 'red' : ETAT_COLOR[r.status]}>
                    {r.opposition_on ? t('etat.opposedOn', { date: fmtDate(r.opposition_on) }) : r.opposition_deadline ? t('etat.deadline', { date: fmtDate(r.opposition_deadline) }) : t(`etat.status.${r.status}`)}
                  </Badge>
                </Table.Td>
                <Table.Td ta="right">
                  <Group gap={4} justify="flex-end" wrap="nowrap">
                    <Anchor size="sm" href={`/api/t/properties/${propertyId}/etats-dates/${r.id}/pdf`} target="_blank">PDF</Anchor>
                    {canEdit && <Button size="compact-xs" variant="subtle" onClick={() => setEditing(r)}>{t('common.edit')}</Button>}
                  </Group>
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
      {editing && <EtatEditModal propertyId={propertyId} row={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function EtatEditModal({ propertyId, row, onClose }: { propertyId: string; row: EtatRow; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const [notified, setNotified] = useState(row.sale_notified_on ?? '');
  const [opposedOn, setOpposedOn] = useState(row.opposition_on ?? '');
  const [amount, setAmount] = useState<number | string>(row.opposition_cents != null ? row.opposition_cents / 100 : row.owed_cents / 100);
  const [closed, setClosed] = useState(row.status === 'closed');
  const save = useMutation({
    mutationFn: () => api.patch(`/api/t/properties/${propertyId}/etats-dates/${row.id}`, {
      saleNotifiedOn: notified || null, oppositionOn: opposedOn || null, oppositionCents: opposedOn ? toCents(amount) : null,
      ...(closed ? { status: 'closed' } : row.status === 'closed' ? { status: opposedOn ? 'opposed' : 'issued' } : {}),
    }),
    onSuccess: () => { refresh(); onClose(); },
  });
  const deadline = notified ? new Date(Date.parse(`${notified}T00:00:00Z`) + 15 * 86_400_000).toISOString().slice(0, 10) : null;
  return (
    <Modal opened onClose={onClose} title={t('etat.follow', { n: row.number, unit: row.ref })}>
      <Stack>
        <Text size="sm" c="dimmed">{t('etat.followHelp')}</Text>
        <TextInput type="date" label={t('etat.notifiedOn')} value={notified} onChange={(e) => setNotified(e.currentTarget.value)} />
        {deadline && <Alert color="orange" variant="light">{t('etat.deadlineIs', { date: fmtDate(deadline) })}</Alert>}
        <Group grow>
          <TextInput type="date" label={t('etat.opposedOnLabel')} value={opposedOn} onChange={(e) => setOpposedOn(e.currentTarget.value)} />
          <NumberInput label={t('etat.opposedAmount')} decimalScale={2} thousandSeparator="," min={0} value={amount} onChange={setAmount} disabled={!opposedOn} />
        </Group>
        <Checkbox checked={closed} onChange={(e) => setClosed(e.currentTarget.checked)} label={t('etat.close')} />
        <ErrorAlert error={save.error} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>{t('common.save')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

// ---------------------------------------------------------------- resident portal
interface MyRecovery {
  plans: { id: string; unitId: string; totalCents: number; paidCents: number; late: boolean; instalments: { no: number; due_on: string; amount_cents: number; paid: number }[] }[];
  demands: { id: string; number: number; issued_on: string; deadline_on: string; amount_cents: number; fee_cents: number; status: string }[];
}
export function PortalRecovery() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['my-recovery'], queryFn: () => api.get<MyRecovery>('/api/r/recovery') });
  const d = q.data;
  if (!d || (!d.plans.length && !d.demands.length)) return null;
  return (
    <>
      {d.plans.map((p) => (
        <Card key={p.id} withBorder>
          <Group justify="space-between" mb="xs">
            <Title order={5}>{t('portal.plan')}</Title>
            <Badge color={p.late ? 'red' : 'teal'} variant="light">{p.late ? t('portal.planLate') : t('portal.planOk')}</Badge>
          </Group>
          <Text size="sm" mb="xs">{t('portal.planPaid', { paid: formatRs(p.paidCents), total: formatRs(p.totalCents) })}</Text>
          <InstalmentsTable rows={p.instalments} />
        </Card>
      ))}
      {d.demands.length > 0 && (
        <Card withBorder>
          <Title order={5} mb="xs">{t('portal.demands')}</Title>
          {d.demands.map((m) => (
            <Group key={m.id} justify="space-between">
              <Text size="sm">{t('recovery.demandN', { n: m.number })} · {fmtDate(m.issued_on)} · {formatRs(m.amount_cents + m.fee_cents)}
                {m.status === 'open' && <Text span size="xs" c="orange"> · {t('recovery.deadline')} {fmtDate(m.deadline_on)}</Text>}
              </Text>
              <Anchor size="sm" href={`/api/r/formal-demands/${m.id}/pdf`} target="_blank">PDF</Anchor>
            </Group>
          ))}
        </Card>
      )}
    </>
  );
}

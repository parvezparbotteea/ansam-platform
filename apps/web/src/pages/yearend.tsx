import { ActionIcon, Alert, Badge, Button, Card, Checkbox, Group, Modal, NumberInput, Select, SimpleGrid, Stack, Table, Text, Textarea, TextInput, Title } from '@mantine/core';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, formatRs } from '../api';
import { ErrorAlert, PageLoader, useNotify } from '../ui';
import { fmtDate } from './finance';

interface KeyRow { id: string; code: string; name: string; status: string }
interface Line { budgetLineId: string | null; heading: string; keyId: string; budgetCents: number; actual: number | string }
interface Preview {
  totals: { budgetCents: number; calledCents: number; actualCents: number; differenceCents: number; toCollectCents: number; toRefundCents: number };
  accounts: { unitId: string; ref: string; amountCents: number }[];
  calledPeriods: number; periods: number;
}
interface Posted {
  id: string; entry_date: string; budget_cents: number; actual_cents: number; status: 'posted' | 'cancelled'; note: string | null; posted_at: string; cancel_reason: string | null;
  lines: { heading: string; key_code: string; budget_cents: number; actual_cents: number }[];
  accounts: { unit_id: string; ref: string; amount_cents: number }[];
}

const toCents = (v: number | string) => Math.round(Number(v || 0) * 100);

/** Year-end adjustment of a budget (régularisation des charges). */
export function YearEndCard({ propertyId, budgetId, budgetStatus, budgetLines, keys, canEdit, onChanged }: {
  propertyId: string; budgetId: string; budgetStatus: 'approved' | 'closed' | 'draft'; budgetLines: { id: string; heading: string; keyId: string; amountCents: number }[];
  keys: KeyRow[]; canEdit: boolean; onChanged: () => void;
}) {
  const { t } = useTranslation();
  const notify = useNotify();
  const url = `/api/t/properties/${propertyId}/budgets/${budgetId}/year-end`;
  const q = useQuery({ queryKey: ['year-end', budgetId], queryFn: () => api.get<{ adjustment: Posted | null }>(url) });
  const [open, setOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const cancel = useMutation({
    mutationFn: () => api.post(`${url}/cancel`, { reason }),
    onSuccess: () => { setCancelling(false); setReason(''); void q.refetch(); onChanged(); },
    onError: notify.error,
  });
  if (q.isLoading) return null;
  const adj = q.data?.adjustment?.status === 'posted' ? q.data.adjustment : null;

  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs">
        <div>
          <Title order={5}>{t('yearEnd.title')}</Title>
          <Text size="xs" c="dimmed">{t('yearEnd.help')}</Text>
        </div>
        {!adj && budgetStatus === 'approved' && canEdit && <Button onClick={() => setOpen(true)}>{t('yearEnd.prepare')}</Button>}
        {adj && canEdit && <Button variant="subtle" color="red" onClick={() => setCancelling(true)}>{t('yearEnd.cancel')}</Button>}
      </Group>
      {adj && (
        <Stack gap="xs">
          <Text size="sm">{t('yearEnd.postedOn', { date: fmtDate(adj.entry_date) })}{adj.note ? ` — ${adj.note}` : ''}</Text>
          <SimpleGrid cols={{ base: 1, md: 2 }}>
            <Table fz="sm">
              <Table.Thead><Table.Tr><Table.Th>{t('finance.heading')}</Table.Th><Table.Th>{t('finance.key')}</Table.Th><Table.Th ta="right">{t('yearEnd.budgeted')}</Table.Th><Table.Th ta="right">{t('yearEnd.actual')}</Table.Th></Table.Tr></Table.Thead>
              <Table.Tbody>
                {adj.lines.map((l, i) => (
                  <Table.Tr key={i}><Table.Td>{l.heading}</Table.Td><Table.Td>{l.key_code}</Table.Td><Table.Td ta="right">{formatRs(l.budget_cents)}</Table.Td><Table.Td ta="right">{formatRs(l.actual_cents)}</Table.Td></Table.Tr>
                ))}
              </Table.Tbody>
              <Table.Tfoot><Table.Tr><Table.Th colSpan={2}>{t('common.total')}</Table.Th><Table.Th ta="right">{formatRs(adj.budget_cents)}</Table.Th><Table.Th ta="right">{formatRs(adj.actual_cents)}</Table.Th></Table.Tr></Table.Tfoot>
            </Table>
            <AccountsTable rows={adj.accounts.map((a) => ({ ref: a.ref, amountCents: a.amount_cents }))} />
          </SimpleGrid>
        </Stack>
      )}
      {!adj && budgetStatus === 'approved' && <Text size="sm" c="dimmed">{t('yearEnd.notYet')}</Text>}
      {open && <YearEndModal url={url} budgetLines={budgetLines} keys={keys} onClose={() => setOpen(false)} onPosted={() => { setOpen(false); void q.refetch(); onChanged(); }} />}
      <Modal opened={cancelling} onClose={() => setCancelling(false)} title={t('yearEnd.cancel')}>
        <Stack>
          <Text size="sm">{t('yearEnd.cancelText')}</Text>
          <Textarea label={t('finance.reason')} required value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setCancelling(false)}>{t('common.cancel')}</Button>
            <Button color="red" disabled={reason.trim().length < 5} loading={cancel.isPending} onClick={() => cancel.mutate()}>{t('yearEnd.cancel')}</Button>
          </Group>
        </Stack>
      </Modal>
    </Card>
  );
}

function AccountsTable({ rows }: { rows: { ref: string; amountCents: number }[] }) {
  const { t } = useTranslation();
  const shown = rows.filter((r) => r.amountCents !== 0);
  return (
    <Table fz="sm" striped>
      <Table.Thead><Table.Tr><Table.Th>{t('property.unitRef')}</Table.Th><Table.Th ta="right">{t('yearEnd.adjustment')}</Table.Th></Table.Tr></Table.Thead>
      <Table.Tbody>
        {shown.map((r) => (
          <Table.Tr key={r.ref}>
            <Table.Td fw={500}>{r.ref}</Table.Td>
            <Table.Td ta="right">
              <Text span c={r.amountCents > 0 ? 'orange' : 'teal'} fw={500}>{formatRs(Math.abs(r.amountCents))}</Text>{' '}
              <Badge size="xs" variant="light" color={r.amountCents > 0 ? 'orange' : 'teal'}>{r.amountCents > 0 ? t('yearEnd.toPay') : t('yearEnd.refund')}</Badge>
            </Table.Td>
          </Table.Tr>
        ))}
        {!shown.length && <Table.Tr><Table.Td colSpan={2}><Text size="sm" c="dimmed">{t('yearEnd.nothing')}</Text></Table.Td></Table.Tr>}
      </Table.Tbody>
    </Table>
  );
}

function YearEndModal({ url, budgetLines, keys, onClose, onPosted }: {
  url: string; budgetLines: { id: string; heading: string; keyId: string; amountCents: number }[]; keys: KeyRow[]; onClose: () => void; onPosted: () => void;
}) {
  const { t } = useTranslation();
  const notify = useNotify();
  const activeKeys = keys.filter((k) => k.status === 'active');
  const [lines, setLines] = useState<Line[]>(budgetLines.map((l) => ({ budgetLineId: l.id, heading: l.heading, keyId: l.keyId, budgetCents: l.amountCents, actual: '' })));
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const [notify_, setNotify] = useState(true);
  const [preview, setPreview] = useState<Preview | null>(null);
  const payload = () => lines.filter((l) => l.heading.trim()).map((l) => ({ budgetLineId: l.budgetLineId, heading: l.heading.trim(), keyId: l.keyId, actualCents: toCents(l.actual) }));
  const change = (i: number, patch: Partial<Line>) => { setPreview(null); setLines((ls) => ls.map((x, j) => (j === i ? { ...x, ...patch } : x))); };
  const run = useMutation({ mutationFn: () => api.post<Preview>(`${url}/preview`, { lines: payload() }), onSuccess: setPreview });
  const post = useMutation({
    mutationFn: () => api.post<{ accounts: number; emailed: number }>(url, { lines: payload(), entryDate: date, note: note || null, notify: notify_ }),
    onSuccess: (r) => { notify.ok(t('yearEnd.posted', { n: r.accounts, emailed: r.emailed })); onPosted(); },
  });
  const allFilled = lines.every((l) => l.actual !== '' || !l.budgetLineId);
  const budgetTotal = lines.reduce((s, l) => s + l.budgetCents, 0);
  const actualTotal = lines.reduce((s, l) => s + toCents(l.actual), 0);

  return (
    <Modal opened onClose={onClose} size="xl" title={t('yearEnd.title')}>
      <Stack>
        <Text size="sm" c="dimmed">{t('yearEnd.modalHelp')}</Text>
        <Table fz="sm">
          <Table.Thead><Table.Tr><Table.Th>{t('finance.heading')}</Table.Th><Table.Th w={190}>{t('finance.key')}</Table.Th><Table.Th ta="right" w={140}>{t('yearEnd.budgeted')}</Table.Th><Table.Th ta="right" w={170}>{t('yearEnd.actual')}</Table.Th><Table.Th w={36} /></Table.Tr></Table.Thead>
          <Table.Tbody>
            {lines.map((l, i) => (
              <Table.Tr key={i}>
                <Table.Td>{l.budgetLineId ? l.heading : <TextInput size="xs" placeholder={t('yearEnd.extraPh')} value={l.heading} onChange={(e) => change(i, { heading: e.currentTarget.value })} />}</Table.Td>
                <Table.Td>{l.budgetLineId ? keys.find((k) => k.id === l.keyId)?.code : (
                  <Select size="xs" allowDeselect={false} value={l.keyId} data={activeKeys.map((k) => ({ value: k.id, label: `${k.code} — ${k.name}` }))} onChange={(v) => v && change(i, { keyId: v })} />
                )}</Table.Td>
                <Table.Td ta="right">{l.budgetLineId ? formatRs(l.budgetCents) : '—'}</Table.Td>
                <Table.Td ta="right"><NumberInput size="xs" min={0} decimalScale={2} thousandSeparator="," placeholder="0.00" value={l.actual} onChange={(v) => change(i, { actual: v })} /></Table.Td>
                <Table.Td>{!l.budgetLineId && <ActionIcon variant="subtle" color="red" onClick={() => { setPreview(null); setLines((ls) => ls.filter((_, j) => j !== i)); }} aria-label="remove">✕</ActionIcon>}</Table.Td>
              </Table.Tr>
            ))}
            <Table.Tr><Table.Td colSpan={5}>
              <Button size="xs" variant="light" onClick={() => setLines((ls) => [...ls, { budgetLineId: null, heading: '', keyId: activeKeys[0]?.id ?? '', budgetCents: 0, actual: '' }])}>{t('yearEnd.addExtra')}</Button>
            </Table.Td></Table.Tr>
          </Table.Tbody>
          <Table.Tfoot><Table.Tr><Table.Th colSpan={2}>{t('common.total')}</Table.Th><Table.Th ta="right">{formatRs(budgetTotal)}</Table.Th><Table.Th ta="right">{formatRs(actualTotal)}</Table.Th><Table.Th /></Table.Tr></Table.Tfoot>
        </Table>
        <ErrorAlert error={run.error} />
        <Group><Button variant="light" disabled={!allFilled} loading={run.isPending} onClick={() => run.mutate()}>{t('yearEnd.preview')}</Button>{!allFilled && <Text size="xs" c="dimmed">{t('yearEnd.fillAll')}</Text>}</Group>
        {run.isPending && <PageLoader />}
        {preview && (
          <Stack gap="xs">
            {preview.calledPeriods < preview.periods && <Alert color="orange">{t('yearEnd.notAllCalled', { called: preview.calledPeriods, periods: preview.periods })}</Alert>}
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <Card withBorder p="sm">
                <Stack gap={4}>
                  <Group justify="space-between"><Text size="sm">{t('yearEnd.called')}</Text><Text size="sm">{formatRs(preview.totals.calledCents)}</Text></Group>
                  <Group justify="space-between"><Text size="sm">{t('yearEnd.actual')}</Text><Text size="sm">{formatRs(preview.totals.actualCents)}</Text></Group>
                  <Group justify="space-between"><Text size="sm" fw={600}>{t('yearEnd.difference')}</Text><Text size="sm" fw={600}>{formatRs(preview.totals.differenceCents)}</Text></Group>
                  <Text size="xs" c="dimmed">{t('yearEnd.collectRefund', { collect: formatRs(preview.totals.toCollectCents), refund: formatRs(preview.totals.toRefundCents) })}</Text>
                </Stack>
              </Card>
              <AccountsTable rows={preview.accounts} />
            </SimpleGrid>
            <Group align="end">
              <TextInput type="date" label={t('yearEnd.entryDate')} value={date} onChange={(e) => setDate(e.currentTarget.value)} w={180} />
              <TextInput label={t('yearEnd.note')} placeholder={t('yearEnd.notePh')} value={note} onChange={(e) => setNote(e.currentTarget.value)} style={{ flex: 1 }} />
            </Group>
            <Checkbox checked={notify_} onChange={(e) => setNotify(e.currentTarget.checked)} label={t('yearEnd.notify')} />
            <Alert color="blue" variant="light">{t('yearEnd.postWarning')}</Alert>
            <ErrorAlert error={post.error} />
            <Group justify="flex-end">
              <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
              <Button loading={post.isPending} onClick={() => post.mutate()}>{t('yearEnd.post')}</Button>
            </Group>
          </Stack>
        )}
      </Stack>
    </Modal>
  );
}

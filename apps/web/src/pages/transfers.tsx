import { Alert, Badge, Button, Card, Checkbox, Group, Modal, Radio, SegmentedControl, Select, Stack, Table, Text, TextInput, Textarea, Title } from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, formatRs } from '../api';
import { ErrorAlert, PageLoader, useNotify } from '../ui';
import { fmtDate } from './finance';
import { PAY_METHODS } from './operations';

interface Preview { unitRef: string; balanceCents: number; currentBalanceCents: number; laterEntries: number; resident: { id: string; full_name: string; relation: string; email: string | null } | null }
type Settlement = 'paid_at_sale' | 'to_buyer' | 'kept_by_seller';

/** Transfer of ownership (sale of a unit) with the seller's balance (PRO-05). */
export function TransferModal({ propertyId, unitId, onClose, onDone }: { propertyId: string; unitId: string; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const today = new Date().toISOString().slice(0, 10);
  const [date, setDate] = useState(today);
  const preview = useQuery({
    queryKey: ['transfer-preview', unitId, date],
    queryFn: () => api.get<Preview>(`/api/t/properties/${propertyId}/units/${unitId}/transfer-preview?date=${date}`),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date),
  });
  const [settlement, setSettlement] = useState<Settlement>('paid_at_sale');
  const [method, setMethod] = useState<string>('cheque');
  const [reference, setReference] = useState('');
  const [sellerName, setSellerName] = useState('');
  const [buyer, setBuyer] = useState({ fullName: '', email: '', phone: '', language: 'en' as 'en' | 'fr' });
  const [replace, setReplace] = useState(true);
  const [invite, setInvite] = useState(true);
  const [note, setNote] = useState('');
  const p = preview.data;
  const sellerIsOwner = p?.resident?.relation === 'owner';
  const balance = p?.balanceCents ?? 0;

  const submit = useMutation({
    mutationFn: async () => {
      const r = await api.post<{ buyerResidentId: string | null; balanceCents: number }>(`/api/t/properties/${propertyId}/units/${unitId}/transfer`, {
        transferDate: date, settlement: balance === 0 ? 'to_buyer' : settlement,
        payment: settlement === 'paid_at_sale' && balance > 0 ? { method, reference: reference || null } : undefined,
        sellerName: sellerName.trim() || undefined,
        buyer: { fullName: buyer.fullName, email: buyer.email || null, phone: buyer.phone || null, language: buyer.language },
        replaceResident: replace, note: note || null,
      });
      if (replace && invite && buyer.email && r.buyerResidentId) {
        await api.post(`/api/t/properties/${propertyId}/residents/invite`, { residentIds: [r.buyerResidentId] });
      }
      return r;
    },
    onSuccess: onDone,
  });

  const needSeller = !sellerIsOwner;
  const valid = buyer.fullName.trim().length >= 2 && (!needSeller || sellerName.trim().length >= 2) && !!p && date <= today;

  return (
    <Modal opened onClose={onClose} size="lg" title={t('transfer.title', { unit: p?.unitRef ?? '' })}>
      <Stack>
        <Text size="sm" c="dimmed">{t('transfer.help')}</Text>
        <TextInput type="date" label={t('transfer.date')} max={today} value={date} onChange={(e) => setDate(e.currentTarget.value)} w={200} />
        {preview.isLoading ? <PageLoader /> : p && (
          <>
            <Card withBorder p="sm">
              <Group justify="space-between">
                <Text size="sm">{t('transfer.balanceAt', { date: fmtDate(date) })}</Text>
                <Text fw={600} c={balance > 0 ? 'orange' : balance < 0 ? 'teal' : undefined}>{formatRs(balance)}</Text>
              </Group>
              <Text size="xs" c="dimmed">{balance > 0 ? t('transfer.sellerOwes') : balance < 0 ? t('transfer.sellerCredit') : t('transfer.upToDate')}</Text>
              {p.laterEntries > 0 && <Text size="xs" c="orange" mt={4}>{t('transfer.laterEntries', { n: p.laterEntries })}</Text>}
            </Card>
            {balance !== 0 && (
              <Radio.Group label={t('transfer.settlement')} value={settlement} onChange={(v) => setSettlement(v as Settlement)}>
                <Stack gap="xs" mt={4}>
                  {(['paid_at_sale', 'kept_by_seller', 'to_buyer'] as const).map((s) => (
                    <Radio key={s} value={s} label={t(`transfer.settle.${s}`)} description={t(`transfer.settleHelp.${s}${balance < 0 ? 'Credit' : ''}`)} />
                  ))}
                </Stack>
              </Radio.Group>
            )}
            {settlement === 'paid_at_sale' && balance > 0 && (
              <Group grow>
                <Select label={t('payments.method')} value={method} onChange={(v) => v && setMethod(v)} allowDeselect={false}
                  data={PAY_METHODS.map((m) => ({ value: m, label: t(`payments.methods.${m}`) }))} />
                <TextInput label={t('finance.reference')} placeholder={t('transfer.referencePh')} value={reference} onChange={(e) => setReference(e.currentTarget.value)} />
              </Group>
            )}
            <TextInput label={t('transfer.seller')} required={needSeller}
              placeholder={sellerIsOwner ? p.resident!.full_name : ''} description={sellerIsOwner ? t('transfer.sellerFromResident') : t('transfer.sellerNeeded')}
              value={sellerName} onChange={(e) => setSellerName(e.currentTarget.value)} />
            <Title order={6} mt="xs">{t('transfer.buyer')}</Title>
            <Group grow>
              <TextInput label={t('residents.fullName')} required value={buyer.fullName} onChange={(e) => setBuyer({ ...buyer, fullName: e.currentTarget.value })} />
              <TextInput label={t('common.email')} type="email" value={buyer.email} onChange={(e) => setBuyer({ ...buyer, email: e.currentTarget.value })} />
            </Group>
            <Group grow align="end">
              <TextInput label={t('common.phone')} value={buyer.phone} onChange={(e) => setBuyer({ ...buyer, phone: e.currentTarget.value })} />
              <SegmentedControl value={buyer.language} onChange={(v) => setBuyer({ ...buyer, language: v as 'en' | 'fr' })} data={[{ value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }]} />
            </Group>
            <Checkbox checked={replace} onChange={(e) => setReplace(e.currentTarget.checked)} label={t('transfer.replace')}
              description={p.resident ? t('transfer.replaceHelp', { name: p.resident.full_name }) : undefined} />
            {replace && buyer.email && <Checkbox checked={invite} onChange={(e) => setInvite(e.currentTarget.checked)} label={t('transfer.invite')} />}
            <Textarea label={t('transfer.note')} placeholder={t('transfer.notePh')} autosize minRows={1} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          </>
        )}
        <ErrorAlert error={submit.error} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
          <Button disabled={!valid} loading={submit.isPending} onClick={() => submit.mutate()}>{t('transfer.confirm')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

interface TransferRow {
  id: string; unit_id: string; ref: string; transfer_date: string; seller_name: string; buyer_name: string; balance_cents: number;
  settlement: Settlement; seller_status: 'open' | 'settled' | 'written_off' | null; seller_note: string | null; note: string | null; receipt_number: number | null;
}
const SELLER_COLOR = { open: 'orange', settled: 'teal', written_off: 'gray' } as const;

/** History of sales, and the balances followed up with former owners (Accounts tab). */
export function TransfersCard({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const q = useQuery({ queryKey: ['transfers', propertyId], queryFn: () => api.get<TransferRow[]>(`/api/t/properties/${propertyId}/transfers`) });
  const [editing, setEditing] = useState<TransferRow | null>(null);
  const [status, setStatus] = useState<string>('settled');
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () => api.patch(`/api/t/properties/${propertyId}/transfers/${editing!.id}`, { sellerStatus: status, sellerNote: note || null }),
    onSuccess: () => { setEditing(null); void qc.invalidateQueries({ queryKey: ['transfers', propertyId] }); },
    onError: notify.error,
  });
  if (q.isLoading) return null;
  const rows = q.data ?? [];
  if (!rows.length) return null;
  const open = rows.filter((r) => r.seller_status === 'open');
  return (
    <Card withBorder>
      <Title order={5} mb="xs">{t('transfer.history')}</Title>
      {open.length > 0 && <Alert color="orange" mb="sm">{t('transfer.openSellers', { n: open.length, total: formatRs(open.reduce((s, r) => s + r.balance_cents, 0)) })}</Alert>}
      <Table fz="sm" striped>
        <Table.Thead><Table.Tr><Table.Th>{t('transfer.date')}</Table.Th><Table.Th>{t('property.unitRef')}</Table.Th><Table.Th>{t('transfer.seller')} → {t('transfer.buyer')}</Table.Th><Table.Th ta="right">{t('transfer.balance')}</Table.Th><Table.Th>{t('transfer.settlement')}</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>
          {rows.map((r) => (
            <Table.Tr key={r.id}>
              <Table.Td>{fmtDate(r.transfer_date)}</Table.Td>
              <Table.Td fw={500}>{r.ref}</Table.Td>
              <Table.Td>{r.seller_name} → {r.buyer_name}{r.note && <Text size="xs" c="dimmed">{r.note}</Text>}</Table.Td>
              <Table.Td ta="right">{formatRs(r.balance_cents)}</Table.Td>
              <Table.Td>
                <Text size="sm">{t(`transfer.settle.${r.settlement}`)}{r.receipt_number ? ` · ${t('bank.receiptNo', { n: r.receipt_number })}` : ''}</Text>
                {r.seller_status && (
                  <Group gap={4}>
                    <Badge size="sm" variant="light" color={SELLER_COLOR[r.seller_status]}>{t(`transfer.sellerStatus.${r.seller_status}`)}</Badge>
                    {canEdit && <Button size="compact-xs" variant="subtle" onClick={() => { setEditing(r); setStatus(r.seller_status === 'open' ? 'settled' : r.seller_status!); setNote(r.seller_note ?? ''); }}>{t('common.edit')}</Button>}
                  </Group>
                )}
                {r.seller_note && <Text size="xs" c="dimmed">{r.seller_note}</Text>}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Modal opened={!!editing} onClose={() => setEditing(null)} title={t('transfer.followUp', { name: editing?.seller_name ?? '' })}>
        <Stack>
          <Text size="sm">{t('transfer.followUpHelp', { amount: formatRs(editing?.balance_cents ?? 0) })}</Text>
          <SegmentedControl value={status} onChange={setStatus} data={(['open', 'settled', 'written_off'] as const).map((s) => ({ value: s, label: t(`transfer.sellerStatus.${s}`) }))} />
          <Textarea label={t('transfer.note')} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
            <Button loading={save.isPending} onClick={() => save.mutate()}>{t('common.save')}</Button>
          </Group>
        </Stack>
      </Modal>
    </Card>
  );
}

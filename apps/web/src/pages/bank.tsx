import { Alert, Badge, Button, Card, Checkbox, Drawer, FileButton, Group, Select, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, formatDate, formatRs } from '../api';
import { ErrorAlert, PageLoader, useNotify } from '../ui';
import { fmtDate } from './finance';
import { readBase64 } from './property-people';

interface StatementRow {
  id: string; file_name: string; imported_at: string; credits_count: number; imported_by_name: string | null;
  to_record: number; unmatched: number; recorded: number; auto_matched: number;
}
interface BankLine {
  id: string; line_no: number; booked_on: string; description: string; amount_cents: number; status: 'unmatched' | 'matched' | 'recorded' | 'ignored';
  unit_id: string | null; unit_ref: string | null; match_reason: 'reference' | 'declaration' | 'unit_amount' | 'manual' | null;
  declaration_id: string | null; duplicate_receipt: number | null; receipt_number: number | null;
}
interface ImportResult { statementId: string; credits: number; alreadyImported: number; matched: number; skipped: number; unreadableRows: number[] }
interface AccountOption { unit_id: string; ref: string; full_name: string | null }

const REASON_COLOR: Record<string, string> = { reference: 'teal', declaration: 'teal', unit_amount: 'yellow', manual: 'blue' };
const STATUS_COLOR: Record<string, string> = { unmatched: 'orange', matched: 'blue', recorded: 'teal', ignored: 'gray' };

/** Bank statement import with automatic matching (Payments tab). */
export function BankStatementsCard({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['bank-statements', propertyId], queryFn: () => api.get<StatementRow[]>(`/api/t/properties/${propertyId}/bank-statements`) });
  const [open, setOpen] = useState<string | null>(null);
  const [last, setLast] = useState<ImportResult | null>(null);
  const upload = useMutation({
    mutationFn: async (f: File) => api.post<ImportResult>(`/api/t/properties/${propertyId}/bank-statements`, { fileName: f.name, fileBase64: await readBase64(f) }),
    onSuccess: (r) => {
      setLast(r);
      void qc.invalidateQueries({ queryKey: ['bank-statements', propertyId] });
      if (r.credits > 0) setOpen(r.statementId);
    },
    onError: notify.error,
  });

  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs">
        <div>
          <Title order={5}>{t('bank.title')}</Title>
          <Text size="xs" c="dimmed">{t('bank.help')}</Text>
        </div>
        {canEdit && (
          <FileButton onChange={(f) => f && upload.mutate(f)} accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
            {(props) => <Button variant="light" loading={upload.isPending} {...props}>{t('bank.import')}</Button>}
          </FileButton>
        )}
      </Group>
      {last && (
        <Alert color={last.credits ? 'teal' : 'gray'} mb="sm" withCloseButton onClose={() => setLast(null)}>
          {t('bank.result', { credits: last.credits, matched: last.matched, already: last.alreadyImported, skipped: last.skipped })}
          {last.unreadableRows.length > 0 && <Text size="xs" c="orange">{t('bank.unreadable', { rows: last.unreadableRows.join(', ') })}</Text>}
        </Alert>
      )}
      {list.isLoading ? <PageLoader /> : (list.data ?? []).length === 0 ? <Text size="sm" c="dimmed">{t('bank.none')}</Text> : (
        <Table fz="sm" striped highlightOnHover>
          <Table.Thead><Table.Tr><Table.Th>{t('bank.file')}</Table.Th><Table.Th>{t('bank.importedOn')}</Table.Th><Table.Th ta="right">{t('bank.credits')}</Table.Th><Table.Th ta="right">{t('bank.autoMatched')}</Table.Th><Table.Th>{t('common.status')}</Table.Th></Table.Tr></Table.Thead>
          <Table.Tbody>
            {(list.data ?? []).map((s) => (
              <Table.Tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => setOpen(s.id)}>
                <Table.Td>{s.file_name}</Table.Td>
                <Table.Td>{formatDate(s.imported_at)}<Text size="xs" c="dimmed">{s.imported_by_name}</Text></Table.Td>
                <Table.Td ta="right">{s.credits_count}</Table.Td>
                <Table.Td ta="right">{s.credits_count ? `${Math.round((100 * s.auto_matched) / s.credits_count)} %` : '—'}</Table.Td>
                <Table.Td>
                  <Group gap={4}>
                    {s.to_record > 0 && <Badge color="blue" variant="light">{t('bank.toRecord', { n: s.to_record })}</Badge>}
                    {s.unmatched > 0 && <Badge color="orange" variant="light">{t('bank.toAssign', { n: s.unmatched })}</Badge>}
                    {s.to_record === 0 && s.unmatched === 0 && <Badge color="teal" variant="light">{t('bank.done')}</Badge>}
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {open && <BankReviewDrawer propertyId={propertyId} statementId={open} canEdit={canEdit} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function BankReviewDrawer({ propertyId, statementId, canEdit, onClose }: { propertyId: string; statementId: string; canEdit: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const key = ['bank-statement', statementId];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ statement: { file_name: string }; lines: BankLine[] }>(`/api/t/properties/${propertyId}/bank-statements/${statementId}`) });
  const accounts = useQuery({ queryKey: ['accounts', propertyId], queryFn: () => api.get<AccountOption[]>(`/api/t/properties/${propertyId}/accounts`) });
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const reload = () => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['bank-statements', propertyId] });
  };
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: { unitId?: string | null; ignored?: boolean } }) => api.patch(`/api/t/properties/${propertyId}/bank-lines/${id}`, body),
    onSuccess: reload, onError: notify.error,
  });
  const lines = q.data?.lines ?? [];
  const recordable = lines.filter((l) => l.status === 'matched');
  // by default every matched line is ticked, except a likely duplicate of a receipt already recorded
  const ticked = selected ?? new Set(recordable.filter((l) => !l.duplicate_receipt).map((l) => l.id));
  const toggle = (id: string) => setSelected(() => { const s = new Set(ticked); if (s.has(id)) s.delete(id); else s.add(id); return s; });
  const record = useMutation({
    mutationFn: () => api.post<{ recorded: number; emailed: number }>(`/api/t/properties/${propertyId}/bank-statements/${statementId}/record`, { lineIds: [...ticked].filter((id) => recordable.some((l) => l.id === id)) }),
    onSuccess: (r) => {
      notify.ok(t('bank.recorded', { n: r.recorded, emailed: r.emailed }));
      setSelected(null);
      reload();
      for (const k of ['payments', 'declarations', 'arrears', 'accounts', 'statement', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] });
    },
    onError: notify.error,
  });
  const count = [...ticked].filter((id) => recordable.some((l) => l.id === id)).length;
  const total = recordable.filter((l) => ticked.has(l.id)).reduce((s, l) => s + l.amount_cents, 0);
  const options = (accounts.data ?? []).map((a) => ({ value: a.unit_id, label: a.full_name ? `${a.ref} — ${a.full_name}` : a.ref }));

  return (
    <Drawer opened onClose={onClose} position="right" size="80rem" title={q.data?.statement.file_name ?? t('bank.title')}>
      {q.isLoading ? <PageLoader /> : (
        <Stack>
          <Text size="sm" c="dimmed">{t('bank.reviewHelp')}</Text>
          <Table.ScrollContainer minWidth={900}>
            <Table fz="sm" striped verticalSpacing={4}>
              <Table.Thead>
                <Table.Tr><Table.Th w={32} /><Table.Th>{t('bank.date')}</Table.Th><Table.Th>{t('bank.description')}</Table.Th><Table.Th ta="right">{t('finance.amount')}</Table.Th><Table.Th w={230}>{t('bank.account')}</Table.Th><Table.Th>{t('bank.how')}</Table.Th><Table.Th /></Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {lines.map((l) => (
                  <Table.Tr key={l.id} style={{ opacity: l.status === 'ignored' ? 0.5 : 1 }}>
                    <Table.Td>{l.status === 'matched' && canEdit && <Checkbox size="xs" checked={ticked.has(l.id)} onChange={() => toggle(l.id)} />}</Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>{fmtDate(l.booked_on)}</Table.Td>
                    <Table.Td>
                      <Text size="sm" lineClamp={2}>{l.description}</Text>
                      {l.duplicate_receipt && l.status !== 'recorded' && <Text size="xs" c="orange">{t('bank.duplicate', { n: l.duplicate_receipt })}</Text>}
                    </Table.Td>
                    <Table.Td ta="right" fw={500} style={{ whiteSpace: 'nowrap' }}>{formatRs(l.amount_cents)}</Table.Td>
                    <Table.Td>
                      {l.status === 'recorded' || l.status === 'ignored' || !canEdit ? (l.unit_ref ?? '—') : (
                        <Select size="xs" searchable clearable placeholder={t('bank.choose')} data={options} value={l.unit_id}
                          onChange={(v) => update.mutate({ id: l.id, body: { unitId: v } })} />
                      )}
                    </Table.Td>
                    <Table.Td>
                      {l.status === 'recorded' ? <Badge color="teal" variant="light">{t('bank.receiptNo', { n: l.receipt_number })}</Badge>
                        : l.match_reason ? (
                          <Tooltip label={t(`bank.reasonHelp.${l.match_reason}`)} multiline w={260}>
                            <Badge color={REASON_COLOR[l.match_reason]} variant="light">{t(`bank.reason.${l.match_reason}`)}</Badge>
                          </Tooltip>
                        ) : <Badge color={STATUS_COLOR[l.status]} variant="light">{t(`bank.status.${l.status}`)}</Badge>}
                    </Table.Td>
                    <Table.Td ta="right">
                      {canEdit && l.status !== 'recorded' && (
                        <Button size="compact-xs" variant="subtle" color="gray" onClick={() => update.mutate({ id: l.id, body: { ignored: l.status !== 'ignored' } })}>
                          {l.status === 'ignored' ? t('bank.restore') : t('bank.ignore')}
                        </Button>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          <ErrorAlert error={record.error} />
          {canEdit && (
            <Group justify="space-between">
              <Text size="sm">{t('bank.selection', { n: count, total: formatRs(total) })}</Text>
              <Button disabled={count === 0} loading={record.isPending} onClick={() => record.mutate()}>{t('bank.recordSelected', { n: count })}</Button>
            </Group>
          )}
        </Stack>
      )}
    </Drawer>
  );
}

import {
  Alert, Anchor, Badge, Button, Card, Checkbox, Drawer, Group, Modal, MultiSelect, NumberInput, SegmentedControl, Select, Stack, Switch, Table, Tabs, Text, Textarea, TextInput, Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api';
import { ErrorAlert, PageLoader, useNotify } from '../ui';

type Majority = 'none' | 'simple' | 'absolute' | 'double' | 'unanimity';
type Choice = 'for' | 'against' | 'abstain';
type Status = 'draft' | 'convened' | 'in_progress' | 'closed' | 'cancelled';
const MU = 'Indian/Mauritius';
const ARTICLE: Record<Majority, string> = { none: '', simple: '664-34', absolute: '664-35', double: '664-37', unanimity: '664-38' };
const STATUS_COLOR: Record<string, string> = { draft: 'gray', convened: 'blue', in_progress: 'orange', closed: 'teal', cancelled: 'red', pending: 'gray', adopted: 'teal', rejected: 'red', second_vote: 'orange', not_voted: 'gray' };

/** Date and time of an instant in a time zone, in the interface language. */
export function when(iso: string | null | undefined, lang: string, timeZone = MU) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat(lang.startsWith('fr') ? 'fr-FR' : 'en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}
/** ISO instant → "2026-12-20T18:00" in Mauritius time, for a datetime-local input. */
function toLocalInput(iso: string | null) {
  if (!iso) return '';
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: MU, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`;
}
function useRefresh() {
  const qc = useQueryClient();
  return () => { for (const k of ['meetings', 'meeting', 'tally']) void qc.invalidateQueries({ queryKey: [k] }); };
}
function MajorityBadge({ m }: { m: Majority }) {
  const { t } = useTranslation();
  return <Badge size="sm" variant="light" color={m === 'none' ? 'gray' : 'grape'}>{t(`meetings.majority.${m}`)}{ARTICLE[m] ? ` · ${ARTICLE[m]}` : ''}</Badge>;
}

// ---------------------------------------------------------------- list
interface MeetingRow {
  id: string; number: number; kind: 'ordinary' | 'extraordinary'; title: string; starts_at: string; location: string | null; status: Status; remote_voting: boolean;
  items: number; acknowledged: number; voters: number; remote_ballots: number; proxies: number;
}

export function MeetingsTab({ propertyId, role }: { propertyId: string; role: string }) {
  const { t, i18n } = useTranslation();
  const canEdit = role === 'manager_admin' || role === 'property_officer';
  const [open, setOpen] = useState<string | null>(null);
  const [create, setCreate] = useState(false);
  const [rules, setRules] = useState(false);
  const q = useQuery({ queryKey: ['meetings', propertyId], queryFn: () => api.get<MeetingRow[]>(`/api/t/properties/${propertyId}/meetings`) });
  if (q.isLoading) return <PageLoader />;
  return (
    <Stack>
      <Group justify="space-between">
        <Text size="sm" c="dimmed" maw={640}>{t('meetings.intro')}</Text>
        <Group>
          <Button variant="default" onClick={() => setRules(true)}>{t('meetings.rules')}</Button>
          {canEdit && <Button onClick={() => setCreate(true)}>{t('meetings.new')}</Button>}
        </Group>
      </Group>
      <ErrorAlert error={q.error} />
      <Table striped highlightOnHover>
        <Table.Thead><Table.Tr>
          <Table.Th>{t('meetings.no')}</Table.Th><Table.Th>{t('meetings.title')}</Table.Th><Table.Th>{t('meetings.date')}</Table.Th><Table.Th>{t('common.status')}</Table.Th>
          <Table.Th>{t('meetings.receipts')}</Table.Th><Table.Th>{t('meetings.remoteBallots')}</Table.Th><Table.Th>{t('meetings.proxies')}</Table.Th>
        </Table.Tr></Table.Thead>
        <Table.Tbody>
          {(q.data ?? []).map((m) => (
            <Table.Tr key={m.id} style={{ cursor: 'pointer' }} onClick={() => setOpen(m.id)}>
              <Table.Td>{m.number}</Table.Td>
              <Table.Td><Text size="sm" fw={500}>{m.title}</Text><Text size="xs" c="dimmed">{t(`meetings.kind.${m.kind}`)} · {t('meetings.itemsN', { n: m.items })}</Text></Table.Td>
              <Table.Td>{when(m.starts_at, i18n.language)}</Table.Td>
              <Table.Td><Badge variant="light" color={STATUS_COLOR[m.status]}>{t(`meetings.status.${m.status}`)}</Badge></Table.Td>
              <Table.Td>{m.voters ? `${m.acknowledged}/${m.voters}` : '—'}</Table.Td>
              <Table.Td>{m.remote_voting ? m.remote_ballots : '—'}</Table.Td>
              <Table.Td>{m.proxies}</Table.Td>
            </Table.Tr>
          ))}
          {!q.data?.length && <Table.Tr><Table.Td colSpan={7}><Text size="sm" c="dimmed">{t('common.none')}</Text></Table.Td></Table.Tr>}
        </Table.Tbody>
      </Table>
      {rules && <RulesModal propertyId={propertyId} canEdit={role === 'manager_admin'} onClose={() => setRules(false)} />}
      {create && <MeetingFormModal propertyId={propertyId} onClose={(id) => { setCreate(false); if (id) setOpen(id); }} />}
      {open && <MeetingDrawer propertyId={propertyId} meetingId={open} canEdit={canEdit} onClose={() => setOpen(null)} />}
    </Stack>
  );
}

// ---------------------------------------------------------------- rules (Code Civil defaults, règlement)
interface Rules { remoteVotingEnabled: boolean; remoteVotingBasis: string | null; remoteVotingBasisOn: string | null; noticeDays: number; proxyMax: number; proxyFreePct: number; voteSuspensionDays: number }
function RulesModal({ propertyId, canEdit, onClose }: { propertyId: string; canEdit: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['meeting-settings', propertyId], queryFn: () => api.get<Rules>(`/api/t/properties/${propertyId}/meeting-settings`) });
  return (
    <Modal opened onClose={onClose} title={t('meetings.rules')} size="lg">
      {q.data ? <RulesForm propertyId={propertyId} initial={q.data} canEdit={canEdit} onClose={onClose} /> : <PageLoader />}
    </Modal>
  );
}
function RulesForm({ propertyId, initial, canEdit, onClose }: { propertyId: string; initial: Rules; canEdit: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const qc = useQueryClient();
  const [v, setV] = useState(initial);
  const m = useMutation({
    mutationFn: () => api.put(`/api/t/properties/${propertyId}/meeting-settings`, v),
    onSuccess: () => { notify.ok(t('common.saved')); void qc.invalidateQueries({ queryKey: ['meeting-settings'] }); onClose(); },
  });
  return (
    <Stack>
      <Group grow>
        <NumberInput label={t('meetings.noticeDays')} description="art. 664-26" min={1} max={90} value={v.noticeDays} onChange={(x) => setV({ ...v, noticeDays: Number(x) })} disabled={!canEdit} />
        <NumberInput label={t('meetings.suspensionDays')} description="art. 664-32" min={30} max={3650} value={v.voteSuspensionDays} onChange={(x) => setV({ ...v, voteSuspensionDays: Number(x) })} disabled={!canEdit} />
      </Group>
      <Group grow>
        <NumberInput label={t('meetings.proxyMax')} description="art. 664-32" min={1} max={50} value={v.proxyMax} onChange={(x) => setV({ ...v, proxyMax: Number(x) })} disabled={!canEdit} />
        <NumberInput label={t('meetings.proxyFreePct')} suffix=" %" min={1} max={100} value={v.proxyFreePct} onChange={(x) => setV({ ...v, proxyFreePct: Number(x) })} disabled={!canEdit} />
      </Group>
      <Switch label={t('meetings.remoteVoting')} checked={v.remoteVotingEnabled} onChange={(e) => setV({ ...v, remoteVotingEnabled: e.currentTarget.checked })} disabled={!canEdit} />
      <Alert variant="light" color="yellow">{t('meetings.remoteLegal')}</Alert>
      {v.remoteVotingEnabled && (
        <Group grow align="flex-start">
          <TextInput label={t('meetings.basis')} placeholder={t('meetings.basisHint')} value={v.remoteVotingBasis ?? ''} onChange={(e) => setV({ ...v, remoteVotingBasis: e.currentTarget.value })} disabled={!canEdit} required />
          <TextInput type="date" label={t('meetings.basisOn')} value={v.remoteVotingBasisOn ?? ''} onChange={(e) => setV({ ...v, remoteVotingBasisOn: e.currentTarget.value || null })} disabled={!canEdit} required />
        </Group>
      )}
      <ErrorAlert error={m.error} />
      {canEdit && <Group justify="flex-end"><Button onClick={() => m.mutate()} loading={m.isPending}>{t('common.save')}</Button></Group>}
    </Stack>
  );
}

// ---------------------------------------------------------------- new meeting
function MeetingFormModal({ propertyId, onClose }: { propertyId: string; onClose: (id?: string) => void }) {
  const { t } = useTranslation();
  const rules = useQuery({ queryKey: ['meeting-settings', propertyId], queryFn: () => api.get<Rules>(`/api/t/properties/${propertyId}/meeting-settings`) });
  const [v, setV] = useState({ kind: 'ordinary', title: '', startsAt: '', location: '', videoUrl: '', remoteVoting: false, remoteCutoffAt: '' });
  const m = useMutation({
    mutationFn: () => api.post<{ id: string }>(`/api/t/properties/${propertyId}/meetings`, { ...v, remoteCutoffAt: v.remoteCutoffAt || null }),
    onSuccess: (r) => onClose(r.id),
  });
  const earliest = rules.data ? new Date(Date.now() + rules.data.noticeDays * 86_400_000).toISOString().slice(0, 10) : null;
  return (
    <Modal opened onClose={() => onClose()} title={t('meetings.new')} size="lg">
      <Stack>
        <SegmentedControl value={v.kind} onChange={(kind) => setV({ ...v, kind })} data={[{ value: 'ordinary', label: t('meetings.kind.ordinary') }, { value: 'extraordinary', label: t('meetings.kind.extraordinary') }]} />
        <TextInput label={t('meetings.title')} placeholder={t('meetings.titleHint')} value={v.title} onChange={(e) => setV({ ...v, title: e.currentTarget.value })} required />
        <TextInput type="datetime-local" label={t('meetings.dateMu')} description={earliest ? t('meetings.earliest', { date: earliest, n: rules.data!.noticeDays }) : undefined} value={v.startsAt} onChange={(e) => setV({ ...v, startsAt: e.currentTarget.value })} required />
        <TextInput label={t('meetings.location')} value={v.location} onChange={(e) => setV({ ...v, location: e.currentTarget.value })} />
        <TextInput label={t('meetings.videoUrl')} value={v.videoUrl} onChange={(e) => setV({ ...v, videoUrl: e.currentTarget.value })} />
        <Checkbox label={t('meetings.allowRemote')} checked={v.remoteVoting} disabled={!rules.data?.remoteVotingEnabled} onChange={(e) => setV({ ...v, remoteVoting: e.currentTarget.checked })}
          description={rules.data?.remoteVotingEnabled ? t('meetings.remoteBasis', { basis: rules.data.remoteVotingBasis }) : t('meetings.remoteOffHint')} />
        {v.remoteVoting && <TextInput type="datetime-local" label={t('meetings.cutoff')} description={t('meetings.cutoffHint')} value={v.remoteCutoffAt} onChange={(e) => setV({ ...v, remoteCutoffAt: e.currentTarget.value })} />}
        <ErrorAlert error={m.error} />
        <Group justify="flex-end"><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!v.title || !v.startsAt}>{t('common.create')}</Button></Group>
      </Stack>
    </Modal>
  );
}

// ---------------------------------------------------------------- meeting drawer
interface Item { id: string; position: number; title: string; body: string | null; majority: Majority; key_id: string | null; key_name: string | null; status: string; amended: boolean; amended_text: string | null; result1: Tally | null; result2: Tally | null }
interface Voter {
  id: string; unit_id: string; ref: string; name: string; email: string | null; weight: number; suspended: boolean; suspended_reason: string | null; suspension_override: string | null;
  notice_channel: string | null; notice_sent_at: string | null; notice_ref: string | null; notice_ack_at: string | null; attendance: 'absent' | 'present' | 'represented' | 'remote';
  notified_at: string | null; notified_channel: string | null; remote_voted: boolean;
}
interface Proxy { id: string; grantor_id: string; grantor_ref: string; grantor_name: string; grantor_weight: number; holder_voter_id: string | null; holder_name: string; instructions: Record<string, Choice>; source: string; status: string; created_at: string }
interface Detail {
  meeting: { id: string; number: number; kind: string; title: string; starts_at: string; location: string | null; video_url: string | null; remote_voting: boolean; remote_cutoff_at: string | null; status: Status; convened_at: string | null; chair_name: string | null; minutes_document_id: string | null; cancel_reason: string | null };
  items: Item[]; documents: { id: string; title: string }[]; voters: Voter[]; proxies: Proxy[];
  rules: { remoteVotingEnabled: boolean; noticeDays: number; proxyMax: number; proxyFreePct: number }; notice: { days: number; required: number; ok: boolean };
}
interface Named { id: string; name: string; weight: number }
interface Tally { majority: Majority; round: 1 | 2; members: number; totalVotes: number; presentVotes: number; forVotes: number; againstVotes: number; abstainVotes: number; required: number; adopted: boolean; secondVote: boolean; against: Named[]; abstain: Named[]; absent: Named[]; suspended: Named[] }

function MeetingDrawer({ propertyId, meetingId, canEdit, onClose }: { propertyId: string; meetingId: string; canEdit: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const url = `/api/t/properties/${propertyId}/meetings/${meetingId}`;
  const q = useQuery({ queryKey: ['meeting', meetingId], queryFn: () => api.get<Detail>(url) });
  const [tab, setTab] = useState<string | null>('agenda');
  const d = q.data;
  return (
    <Drawer opened onClose={onClose} position="right" size="80rem" title={d ? `${t('meetings.meetingN', { n: d.meeting.number })} — ${d.meeting.title}` : ''}>
      {!d ? <PageLoader /> : (
        <Stack>
          <Group gap="xs">
            <Badge variant="light" color={STATUS_COLOR[d.meeting.status]}>{t(`meetings.status.${d.meeting.status}`)}</Badge>
            <Text size="sm">{when(d.meeting.starts_at, i18n.language)} ({t('meetings.mu')}){d.meeting.location ? ` · ${d.meeting.location}` : ''}</Text>
            {d.meeting.remote_voting && <Badge size="sm" variant="outline">{t('meetings.remoteUntil', { date: when(d.meeting.remote_cutoff_at, i18n.language) })}</Badge>}
          </Group>
          {d.meeting.status === 'draft' && (
            <Alert variant="light" color={d.notice.ok ? 'teal' : 'red'}>
              {d.notice.ok ? t('meetings.noticeOk', { days: d.notice.days, n: d.notice.required }) : t('meetings.noticeLate', { days: d.notice.days, n: d.notice.required })}
            </Alert>
          )}
          {d.meeting.status === 'cancelled' && <Alert color="red" variant="light">{t('meetings.cancelledBecause', { reason: d.meeting.cancel_reason })}</Alert>}
          <Tabs value={tab} onChange={setTab}>
            <Tabs.List>
              <Tabs.Tab value="agenda">{t('meetings.tabAgenda')}</Tabs.Tab>
              <Tabs.Tab value="owners" disabled={d.meeting.status === 'draft'}>{t('meetings.tabOwners')}</Tabs.Tab>
              <Tabs.Tab value="proxies" disabled={d.meeting.status === 'draft'}>{t('meetings.tabProxies')}</Tabs.Tab>
              <Tabs.Tab value="meeting" disabled={d.meeting.status === 'draft' || d.meeting.status === 'cancelled'}>{t('meetings.tabMeeting')}</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="agenda" pt="md"><AgendaPanel propertyId={propertyId} url={url} d={d} canEdit={canEdit} /></Tabs.Panel>
            <Tabs.Panel value="owners" pt="md">{tab === 'owners' && <OwnersPanel url={url} d={d} canEdit={canEdit} />}</Tabs.Panel>
            <Tabs.Panel value="proxies" pt="md">{tab === 'proxies' && <ProxiesPanel url={url} d={d} canEdit={canEdit} />}</Tabs.Panel>
            <Tabs.Panel value="meeting" pt="md">{tab === 'meeting' && <SessionPanel url={url} d={d} canEdit={canEdit} />}</Tabs.Panel>
          </Tabs>
        </Stack>
      )}
    </Drawer>
  );
}

// ---------------------------------------------------------------- agenda, meeting pack, notice
const LIBRARY: { key: string; majority: Majority }[] = [
  { key: 'report', majority: 'none' }, { key: 'accounts', majority: 'simple' }, { key: 'quietus', majority: 'simple' }, { key: 'budget', majority: 'simple' },
  { key: 'syndic', majority: 'absolute' }, { key: 'council', majority: 'absolute' }, { key: 'works', majority: 'absolute' }, { key: 'reglement', majority: 'double' },
];

function AgendaPanel({ propertyId, url, d, canEdit }: { propertyId: string; url: string; d: Detail; canEdit: boolean }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const refresh = useRefresh();
  const draft = d.meeting.status === 'draft';
  const [edit, setEdit] = useState<Item | 'new' | null>(null);
  const [convene, setConvene] = useState(false);
  const [cancel, setCancel] = useState(false);
  const docs = useQuery({ queryKey: ['documents', propertyId], queryFn: () => api.get<{ id: string; title: string; visibility: string; status: string }[]>(`/api/t/properties/${propertyId}/documents`) });
  const del = useMutation({ mutationFn: (iid: string) => api.del(`${url}/items/${iid}`), onSuccess: refresh, onError: notify.error });
  const move = useMutation({ mutationFn: (p: { iid: string; position: number }) => api.patch(`${url}/items/${p.iid}`, { position: p.position }), onSuccess: refresh, onError: notify.error });
  const pack = useMutation({ mutationFn: (ids: string[]) => api.put(`${url}/documents`, { documentIds: ids }), onSuccess: refresh, onError: notify.error });
  const shared = (docs.data ?? []).filter((x) => x.visibility === 'residents' && x.status === 'active');
  return (
    <Stack>
      <Table>
        <Table.Thead><Table.Tr><Table.Th w={40}>#</Table.Th><Table.Th>{t('meetings.resolution')}</Table.Th><Table.Th>{t('meetings.majorityLabel')}</Table.Th><Table.Th /></Table.Tr></Table.Thead>
        <Table.Tbody>
          {d.items.map((i, n) => (
            <Table.Tr key={i.id}>
              <Table.Td>{i.position}</Table.Td>
              <Table.Td><Text size="sm" fw={500}>{i.title}</Text>{i.body && <Text size="xs" c="dimmed" lineClamp={2}>{i.body}</Text>}{i.key_name && <Text size="xs" c="dimmed">{t('meetings.keyOnly', { key: i.key_name })}</Text>}</Table.Td>
              <Table.Td><MajorityBadge m={i.majority} /></Table.Td>
              <Table.Td>{draft && canEdit && (
                <Group gap={4} justify="flex-end" wrap="nowrap">
                  <Button size="compact-xs" variant="subtle" disabled={n === 0} onClick={() => move.mutate({ iid: i.id, position: i.position - 1 })}>↑</Button>
                  <Button size="compact-xs" variant="subtle" disabled={n === d.items.length - 1} onClick={() => move.mutate({ iid: i.id, position: i.position + 1 })}>↓</Button>
                  <Button size="compact-xs" variant="subtle" onClick={() => setEdit(i)}>{t('common.edit')}</Button>
                  <Button size="compact-xs" variant="subtle" color="red" onClick={() => del.mutate(i.id)}>×</Button>
                </Group>
              )}</Table.Td>
            </Table.Tr>
          ))}
          {!d.items.length && <Table.Tr><Table.Td colSpan={4}><Text size="sm" c="dimmed">{t('meetings.noItems')}</Text></Table.Td></Table.Tr>}
        </Table.Tbody>
      </Table>
      {draft && canEdit && <Group><Button variant="light" onClick={() => setEdit('new')}>{t('meetings.addItem')}</Button></Group>}
      <MultiSelect label={t('meetings.pack')} description={t('meetings.packHint')} data={shared.map((x) => ({ value: x.id, label: x.title }))}
        value={d.documents.map((x) => x.id)} onChange={(ids) => pack.mutate(ids)} disabled={!canEdit || !(draft || d.meeting.status === 'convened')} searchable clearable />
      <Group>
        <Anchor href={`${url}/notice.pdf?lang=fr`} target="_blank">{t('meetings.noticePdf')} (FR)</Anchor>
        <Anchor href={`${url}/notice.pdf?lang=en`} target="_blank">{t('meetings.noticePdf')} (EN)</Anchor>
      </Group>
      {canEdit && (draft || d.meeting.status === 'convened') && (
        <Group justify="flex-end">
          <Button variant="subtle" color="red" onClick={() => setCancel(true)}>{t('meetings.cancel')}</Button>
          {draft && <Button onClick={() => setConvene(true)} disabled={!d.items.length}>{t('meetings.convene')}</Button>}
        </Group>
      )}
      {edit && <ItemModal propertyId={propertyId} url={url} item={edit === 'new' ? null : edit} onClose={() => { setEdit(null); refresh(); }} />}
      {convene && <ConveneModal url={url} d={d} onClose={() => { setConvene(false); refresh(); }} />}
      {cancel && <ReasonModal title={t('meetings.cancel')} onSubmit={(reason) => api.post(`${url}/cancel`, { reason })} onClose={() => { setCancel(false); refresh(); }} />}
    </Stack>
  );
}

function ItemModal({ propertyId, url, item, onClose }: { propertyId: string; url: string; item: Item | null; onClose: () => void }) {
  const { t } = useTranslation();
  const keys = useQuery({ queryKey: ['keys', propertyId], queryFn: () => api.get<{ id: string; name: string; isGeneral: boolean }[]>(`/api/t/properties/${propertyId}/keys`) });
  const [v, setV] = useState({ title: item?.title ?? '', body: item?.body ?? '', majority: item?.majority ?? 'simple' as Majority, keyId: item?.key_id ?? null as string | null });
  const m = useMutation({ mutationFn: () => (item ? api.patch(`${url}/items/${item.id}`, v) : api.post(`${url}/items`, v)), onSuccess: onClose });
  return (
    <Modal opened onClose={onClose} title={item ? t('common.edit') : t('meetings.addItem')} size="lg">
      <Stack>
        {!item && (
          <Select label={t('meetings.library')} placeholder={t('meetings.libraryHint')} clearable
            data={LIBRARY.map((l) => ({ value: l.key, label: t(`meetings.lib.${l.key}`) }))}
            onChange={(k) => { const l = LIBRARY.find((x) => x.key === k); if (l) setV({ ...v, title: t(`meetings.lib.${l.key}`), majority: l.majority }); }} />
        )}
        <TextInput label={t('meetings.resolution')} value={v.title} onChange={(e) => setV({ ...v, title: e.currentTarget.value })} required />
        <Textarea label={t('meetings.text')} autosize minRows={3} value={v.body} onChange={(e) => setV({ ...v, body: e.currentTarget.value })} />
        <Select label={t('meetings.majorityLabel')} value={v.majority} onChange={(x) => setV({ ...v, majority: (x ?? 'simple') as Majority })}
          data={(['none', 'simple', 'absolute', 'double', 'unanimity'] as Majority[]).map((x) => ({ value: x, label: `${t(`meetings.majority.${x}`)}${ARTICLE[x] ? ` (art. ${ARTICLE[x]})` : ''}` }))} />
        <Text size="xs" c="dimmed">{t(`meetings.majorityHelp.${v.majority}`)}</Text>
        <Select label={t('meetings.voters')} description={t('meetings.votersHint')} clearable value={v.keyId} onChange={(x) => setV({ ...v, keyId: x })}
          data={(keys.data ?? []).filter((k) => !k.isGeneral).map((k) => ({ value: k.id, label: k.name }))} placeholder={t('meetings.allOwners')} />
        <ErrorAlert error={m.error} />
        <Group justify="flex-end"><Button onClick={() => m.mutate()} loading={m.isPending} disabled={v.title.length < 2}>{t('common.save')}</Button></Group>
      </Stack>
    </Modal>
  );
}

function ConveneModal({ url, d, onClose }: { url: string; d: Detail; onClose: () => void }) {
  const { t } = useTranslation();
  const [result, setResult] = useState<{ voters: number; emailed: number; toPost: number; suspended: number } | null>(null);
  const m = useMutation({ mutationFn: () => api.post<typeof result>(`${url}/convene`), onSuccess: setResult });
  const err = m.error instanceof ApiError && m.error.code === 'notice_too_late' ? m.error.data as { days: number; required: number } : null;
  return (
    <Modal opened onClose={onClose} title={t('meetings.convene')}>
      {result ? (
        <Stack>
          <Alert color="teal" variant="light">{t('meetings.convened', result)}</Alert>
          {result.toPost > 0 && <Text size="sm">{t('meetings.toPostHint')}</Text>}
          <Group justify="flex-end"><Button onClick={onClose}>{t('common.close')}</Button></Group>
        </Stack>
      ) : (
        <Stack>
          <Text size="sm">{t('meetings.conveneHelp', { n: d.items.length, days: d.notice.days })}</Text>
          {err ? <Alert color="red" variant="light">{t('meetings.noticeLate', { days: err.days, n: err.required })}</Alert> : <ErrorAlert error={m.error} />}
          <Group justify="flex-end"><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!d.notice.ok}>{t('meetings.sendNotice')}</Button></Group>
        </Stack>
      )}
    </Modal>
  );
}

function ReasonModal({ title, label, onSubmit, onClose }: { title: string; label?: string; onSubmit: (text: string) => Promise<unknown>; onClose: () => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const m = useMutation({ mutationFn: () => onSubmit(text), onSuccess: onClose });
  return (
    <Modal opened onClose={onClose} title={title}>
      <Stack>
        <Textarea label={label ?? t('meetings.reason')} autosize minRows={2} value={text} onChange={(e) => setText(e.currentTarget.value)} />
        <ErrorAlert error={m.error} />
        <Group justify="flex-end"><Button onClick={() => m.mutate()} loading={m.isPending} disabled={text.trim().length < 3}>{t('common.save')}</Button></Group>
      </Stack>
    </Modal>
  );
}

// ---------------------------------------------------------------- owners: notice, receipt, suspension, attendance
function OwnersPanel({ url, d, canEdit }: { url: string; d: Detail; canEdit: boolean }) {
  const { t, i18n } = useTranslation();
  const notify = useNotify();
  const refresh = useRefresh();
  const [notice, setNotice] = useState<Voter | null>(null);
  const [lift, setLift] = useState<Voter | null>(null);
  const patch = useMutation({ mutationFn: (p: { vid: string; body: unknown }) => api.patch(`${url}/voters/${p.vid}`, p.body), onSuccess: refresh, onError: notify.error });
  const live = d.meeting.status === 'in_progress';
  const total = d.voters.filter((v) => !v.suspended).reduce((s, v) => s + v.weight, 0);
  const attending = d.voters.filter((v) => !v.suspended && v.attendance !== 'absent').reduce((s, v) => s + v.weight, 0);
  return (
    <Stack>
      <Group gap="lg">
        <Text size="sm">{t('meetings.ownersN', { n: d.voters.length })}</Text>
        <Text size="sm">{t('meetings.ackN', { n: d.voters.filter((v) => v.notice_ack_at).length })}</Text>
        <Text size="sm" c={d.voters.some((v) => !v.notice_sent_at) ? 'red' : undefined}>{t('meetings.notSentN', { n: d.voters.filter((v) => !v.notice_sent_at).length })}</Text>
        {live && <Text size="sm" fw={600}>{t('meetings.attendingVotes', { votes: attending, total })}</Text>}
      </Group>
      <Table striped>
        <Table.Thead><Table.Tr>
          <Table.Th>{t('property.unit')}</Table.Th><Table.Th>{t('meetings.owner')}</Table.Th><Table.Th>{t('meetings.votes')}</Table.Th><Table.Th>{t('meetings.notice')}</Table.Th>
          <Table.Th>{t('meetings.receipt')}</Table.Th><Table.Th>{t('meetings.attendance')}</Table.Th><Table.Th>{t('meetings.notified')}</Table.Th>
        </Table.Tr></Table.Thead>
        <Table.Tbody>
          {d.voters.map((v) => (
            <Table.Tr key={v.id}>
              <Table.Td>{v.ref}</Table.Td>
              <Table.Td><Text size="sm">{v.name}</Text><Text size="xs" c="dimmed">{v.email ?? t('meetings.noEmail')}</Text></Table.Td>
              <Table.Td>
                <Text size="sm">{v.weight}</Text>
                {v.suspended && <Badge size="xs" color="red" variant="light" title={v.suspended_reason ?? ''}>{t('meetings.suspended')}</Badge>}
                {v.suspension_override && <Badge size="xs" color="gray" variant="light" title={v.suspension_override}>{t('meetings.lifted')}</Badge>}
                {canEdit && d.meeting.status !== 'closed' && (v.suspended
                  ? <Anchor size="xs" display="block" onClick={() => setLift(v)}>{t('meetings.lift')}</Anchor>
                  : v.suspension_override && <Anchor size="xs" display="block" onClick={() => patch.mutate({ vid: v.id, body: { restoreSuspension: true } })}>{t('meetings.restore')}</Anchor>)}
              </Table.Td>
              <Table.Td>
                {v.notice_sent_at ? <Text size="xs">{t(`meetings.channel.${v.notice_channel}`)} · {when(v.notice_sent_at, i18n.language).split(',').slice(0, 2).join(',')}{v.notice_ref ? ` · ${v.notice_ref}` : ''}</Text> : <Badge size="xs" color="red" variant="light">{t('meetings.toSend')}</Badge>}
                {canEdit && d.meeting.status === 'convened' && <Anchor size="xs" display="block" onClick={() => setNotice(v)}>{t('meetings.recordNotice')}</Anchor>}
              </Table.Td>
              <Table.Td>{v.notice_ack_at ? <Badge size="xs" color="teal" variant="light">{t('meetings.acknowledged')}</Badge> : '—'}</Table.Td>
              <Table.Td>
                {live && canEdit && (v.attendance === 'absent' || v.attendance === 'present')
                  ? <SegmentedControl size="xs" value={v.attendance} onChange={(x) => patch.mutate({ vid: v.id, body: { attendance: x } })}
                      data={[{ value: 'present', label: t('meetings.att.present') }, { value: 'absent', label: t('meetings.att.absent') }]} />
                  : <Badge size="sm" variant="light" color={v.attendance === 'absent' ? 'gray' : 'teal'}>{t(`meetings.att.${v.attendance}`)}</Badge>}
                {v.remote_voted && v.attendance !== 'remote' && <Badge size="xs" variant="outline" ml={4}>{t('meetings.votedRemotely')}</Badge>}
              </Table.Td>
              <Table.Td>{v.notified_at ? <Text size="xs">{t(`meetings.channel.${v.notified_channel ?? 'email'}`)}</Text> : '—'}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      {notice && <NoticeModal url={url} v={notice} onClose={() => { setNotice(null); refresh(); }} />}
      {lift && <ReasonModal title={t('meetings.lift')} label={t('meetings.liftReason')} onSubmit={(reason) => api.patch(`${url}/voters/${lift.id}`, { liftSuspension: reason })} onClose={() => { setLift(null); refresh(); }} />}
    </Stack>
  );
}

function NoticeModal({ url, v, onClose }: { url: string; v: Voter; onClose: () => void }) {
  const { t } = useTranslation();
  const [f, setF] = useState({ noticeChannel: v.notice_channel === 'hand' ? 'hand' : 'post', noticeSentOn: new Date().toISOString().slice(0, 10), noticeRef: v.notice_ref ?? '' });
  const m = useMutation({ mutationFn: () => api.patch(`${url}/voters/${v.id}`, f), onSuccess: onClose });
  return (
    <Modal opened onClose={onClose} title={`${t('meetings.recordNotice')} — ${v.ref}`}>
      <Stack>
        <SegmentedControl value={f.noticeChannel} onChange={(x) => setF({ ...f, noticeChannel: x })} data={[{ value: 'post', label: t('meetings.channel.post') }, { value: 'hand', label: t('meetings.channel.hand') }]} />
        <TextInput type="date" label={t('meetings.sentOn')} value={f.noticeSentOn} onChange={(e) => setF({ ...f, noticeSentOn: e.currentTarget.value })} />
        <TextInput label={t('meetings.noticeRef')} description={t('meetings.noticeRefHint')} value={f.noticeRef} onChange={(e) => setF({ ...f, noticeRef: e.currentTarget.value })} />
        <ErrorAlert error={m.error} />
        <Group justify="flex-end"><Button onClick={() => m.mutate()} loading={m.isPending}>{t('common.save')}</Button></Group>
      </Stack>
    </Modal>
  );
}

// ---------------------------------------------------------------- proxies
function ProxiesPanel({ url, d, canEdit }: { url: string; d: Detail; canEdit: boolean }) {
  const { t, i18n } = useTranslation();
  const notify = useNotify();
  const refresh = useRefresh();
  const [add, setAdd] = useState(false);
  const revoke = useMutation({ mutationFn: (xid: string) => api.post(`${url}/proxies/${xid}/revoke`), onSuccess: refresh, onError: notify.error });
  const open = d.meeting.status === 'convened' || d.meeting.status === 'in_progress';
  const active = d.proxies.filter((p) => p.status === 'active');
  const total = d.voters.reduce((s, v) => s + v.weight, 0);
  const byHolder = new Map<string, { name: string; n: number; votes: number }>();
  for (const p of active) {
    const k = p.holder_voter_id ?? p.holder_name.toLowerCase();
    const h = byHolder.get(k) ?? { name: p.holder_name, n: 0, votes: d.voters.find((v) => v.id === p.holder_voter_id)?.weight ?? 0 };
    h.n++; h.votes += p.grantor_weight;
    byHolder.set(k, h);
  }
  const itemTitle = (id: string) => d.items.find((i) => i.id === id)?.position;
  return (
    <Stack>
      <Text size="sm" c="dimmed">{t('meetings.proxyRule', { max: d.rules.proxyMax, pct: d.rules.proxyFreePct })}</Text>
      {[...byHolder.values()].length > 0 && (
        <Group gap="xs">{[...byHolder.values()].map((h) => <Badge key={h.name} variant="light" color={h.n > d.rules.proxyMax ? 'orange' : 'blue'}>{h.name}: {h.n} · {((h.votes * 100) / (total || 1)).toFixed(1)} %</Badge>)}</Group>
      )}
      <Table striped>
        <Table.Thead><Table.Tr><Table.Th>{t('meetings.grantor')}</Table.Th><Table.Th>{t('meetings.holder')}</Table.Th><Table.Th>{t('meetings.instructions')}</Table.Th><Table.Th>{t('meetings.source')}</Table.Th><Table.Th>{t('common.status')}</Table.Th><Table.Th /></Table.Tr></Table.Thead>
        <Table.Tbody>
          {d.proxies.map((p) => (
            <Table.Tr key={p.id} opacity={p.status === 'active' ? 1 : 0.5}>
              <Table.Td>{p.grantor_ref} — {p.grantor_name} ({p.grantor_weight})</Table.Td>
              <Table.Td>{p.holder_name}</Table.Td>
              <Table.Td><Text size="xs">{Object.entries(p.instructions).map(([k, c]) => `${itemTitle(k)}: ${t(`meetings.choice.${c}`)}`).join(' · ') || t('meetings.free')}</Text></Table.Td>
              <Table.Td>{t(`meetings.src.${p.source}`)} · {when(p.created_at, i18n.language).split(',').slice(0, 2).join(',')}</Table.Td>
              <Table.Td><Badge size="sm" variant="light" color={p.status === 'active' ? 'teal' : 'gray'}>{t(`meetings.pstatus.${p.status}`)}</Badge></Table.Td>
              <Table.Td>{canEdit && open && p.status === 'active' && <Button size="compact-xs" variant="subtle" color="red" onClick={() => revoke.mutate(p.id)}>{t('meetings.revoke')}</Button>}</Table.Td>
            </Table.Tr>
          ))}
          {!d.proxies.length && <Table.Tr><Table.Td colSpan={6}><Text size="sm" c="dimmed">{t('common.none')}</Text></Table.Td></Table.Tr>}
        </Table.Tbody>
      </Table>
      {canEdit && open && <Group><Button variant="light" onClick={() => setAdd(true)}>{t('meetings.addProxy')}</Button></Group>}
      {add && <ProxyModal url={url} d={d} onClose={() => { setAdd(false); refresh(); }} />}
    </Stack>
  );
}

function ProxyModal({ url, d, onClose }: { url: string; d: Detail; onClose: () => void }) {
  const { t } = useTranslation();
  const [grantorId, setGrantor] = useState<string | null>(null);
  const [holderVoterId, setHolder] = useState<string | null>(null);
  const [holderName, setHolderName] = useState('');
  const [holderIsStaff, setStaff] = useState(false);
  const [instructions, setInstructions] = useState<Record<string, Choice>>({});
  const m = useMutation({ mutationFn: () => api.post(`${url}/proxies`, { grantorId, holderVoterId, holderName: holderVoterId ? null : holderName, holderIsStaff, instructions }), onSuccess: onClose });
  const owners = d.voters.map((v) => ({ value: v.id, label: `${v.ref} — ${v.name} (${v.weight})` }));
  return (
    <Modal opened onClose={onClose} title={t('meetings.addProxy')} size="lg">
      <Stack>
        <Select label={t('meetings.grantor')} data={owners} value={grantorId} onChange={setGrantor} searchable required />
        <Select label={t('meetings.holderOwner')} data={owners.filter((o) => o.value !== grantorId)} value={holderVoterId} onChange={setHolder} searchable clearable />
        {!holderVoterId && <TextInput label={t('meetings.holderName')} value={holderName} onChange={(e) => setHolderName(e.currentTarget.value)} />}
        <Checkbox label={t('meetings.holderStaff')} checked={holderIsStaff} onChange={(e) => setStaff(e.currentTarget.checked)} />
        <InstructionsInput items={d.items} value={instructions} onChange={setInstructions} />
        <ErrorAlert error={m.error} />
        <Group justify="flex-end"><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!grantorId || (!holderVoterId && holderName.trim().length < 2)}>{t('common.save')}</Button></Group>
      </Stack>
    </Modal>
  );
}

function InstructionsInput({ items, value, onChange }: { items: { id: string; position: number; title: string; majority: Majority }[]; value: Record<string, Choice>; onChange: (v: Record<string, Choice>) => void }) {
  const { t } = useTranslation();
  return (
    <Stack gap={6}>
      <Text size="sm" fw={500}>{t('meetings.instructions')}</Text>
      {items.filter((i) => i.majority !== 'none').map((i) => (
        <Group key={i.id} justify="space-between" wrap="nowrap">
          <Text size="sm" style={{ flex: 1 }}>{i.position}. {i.title}</Text>
          <SegmentedControl size="xs" value={value[i.id] ?? 'free'} onChange={(x) => { const n = { ...value }; if (x === 'free') delete n[i.id]; else n[i.id] = x as Choice; onChange(n); }}
            data={[{ value: 'free', label: t('meetings.free') }, { value: 'for', label: t('meetings.choice.for') }, { value: 'against', label: t('meetings.choice.against') }, { value: 'abstain', label: t('meetings.choice.abstain') }]} />
        </Group>
      ))}
    </Stack>
  );
}

// ---------------------------------------------------------------- the meeting: open, votes, close
function SessionPanel({ url, d, canEdit }: { url: string; d: Detail; canEdit: boolean }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const refresh = useRefresh();
  const [vote, setVote] = useState<{ item: Item; round: 1 | 2 } | null>(null);
  const [amend, setAmend] = useState<Item | null>(null);
  const [close, setClose] = useState(false);
  const [f, setF] = useState({ chairName: '', secretaryName: '', scrutineers: '' });
  const open = useMutation({ mutationFn: () => api.post(`${url}/open`, f), onSuccess: refresh, onError: notify.error });
  const skip = useMutation({ mutationFn: (iid: string) => api.post(`${url}/items/${iid}/skip`), onSuccess: refresh, onError: notify.error });
  const live = d.meeting.status === 'in_progress';
  if (d.meeting.status === 'convened') {
    return (
      <Stack maw={560}>
        <Text size="sm">{t('meetings.openHelp')}</Text>
        <TextInput label={t('meetings.chair')} value={f.chairName} onChange={(e) => setF({ ...f, chairName: e.currentTarget.value })} />
        <TextInput label={t('meetings.secretary')} value={f.secretaryName} onChange={(e) => setF({ ...f, secretaryName: e.currentTarget.value })} />
        <TextInput label={t('meetings.scrutineers')} value={f.scrutineers} onChange={(e) => setF({ ...f, scrutineers: e.currentTarget.value })} />
        {canEdit && <Group><Button onClick={() => open.mutate()} loading={open.isPending}>{t('meetings.open')}</Button></Group>}
      </Stack>
    );
  }
  return (
    <Stack>
      {live && <Alert variant="light" color="blue">{t('meetings.liveHelp')}</Alert>}
      {d.items.map((i) => {
        const r = i.result2 ?? i.result1;
        return (
          <Card key={i.id} withBorder>
            <Group justify="space-between" align="flex-start">
              <Stack gap={4} style={{ flex: 1 }}>
                <Group gap="xs"><Text fw={600}>{i.position}. {i.title}</Text><MajorityBadge m={i.majority} />{i.majority !== 'none' && <Badge variant="light" color={STATUS_COLOR[i.status]}>{t(`meetings.istatus.${i.status}`)}</Badge>}</Group>
                {i.amended && <Text size="xs" c="orange">{t('meetings.amendedText', { text: i.amended_text })}</Text>}
                {r && <Text size="sm">{t('meetings.result', { round: r.round, for: r.forVotes, against: r.againstVotes, abstain: r.abstainVotes, required: r.required, total: r.totalVotes })}</Text>}
                {i.status === 'second_vote' && <Text size="sm" c="orange">{t('meetings.secondVoteHelp')}</Text>}
              </Stack>
              {live && canEdit && i.majority !== 'none' && (
                <Group gap="xs">
                  {i.status === 'pending' && <Button size="xs" variant="subtle" onClick={() => setAmend(i)}>{t('meetings.amend')}</Button>}
                  {(i.status === 'pending' || (i.status !== 'second_vote' && !i.result2 && i.status !== 'not_voted')) && <Button size="xs" onClick={() => setVote({ item: i, round: 1 })}>{i.result1 ? t('meetings.revote') : t('meetings.vote')}</Button>}
                  {(i.status === 'second_vote' || i.result2) && <Button size="xs" color="orange" onClick={() => setVote({ item: i, round: 2 })}>{t('meetings.secondVote')}</Button>}
                  {i.status === 'pending' && <Button size="xs" variant="subtle" color="gray" onClick={() => skip.mutate(i.id)}>{t('meetings.skip')}</Button>}
                </Group>
              )}
            </Group>
          </Card>
        );
      })}
      <Group>
        <Anchor href={`${url}/minutes.pdf?lang=fr`} target="_blank">{t('meetings.minutesPdf')} (FR)</Anchor>
        <Anchor href={`${url}/minutes.pdf?lang=en`} target="_blank">{t('meetings.minutesPdf')} (EN)</Anchor>
        {d.meeting.minutes_document_id && <Badge variant="light" color="teal">{t('meetings.minutesShared')}</Badge>}
      </Group>
      {live && canEdit && <Group justify="flex-end"><Button color="teal" onClick={() => setClose(true)}>{t('meetings.close')}</Button></Group>}
      {vote && <VoteModal url={url} item={vote.item} round={vote.round} onClose={() => { setVote(null); refresh(); }} />}
      {amend && <ReasonModal title={t('meetings.amend')} label={t('meetings.amendLabel')} onSubmit={(text) => api.post(`${url}/items/${amend.id}/amend`, { text })} onClose={() => { setAmend(null); refresh(); }} />}
      {close && <CloseModal url={url} onClose={() => { setClose(false); refresh(); }} />}
    </Stack>
  );
}

interface TallyVoter { id: string; ref: string; name: string; weight: number; suspended: boolean; attendance: string; choice: Choice | null; fixed: 'remote' | 'proxy' | null; proxyHolder: string | null }
function VoteModal({ url, item, round, onClose }: { url: string; item: Item; round: 1 | 2; onClose: () => void }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['tally', item.id, round], queryFn: () => api.get<{ voters: TallyVoter[]; tally: Tally }>(`${url}/items/${item.id}/tally?round=${round}`) });
  const [choices, setChoices] = useState<Record<string, Choice | 'none'>>({});
  const [result, setResult] = useState<{ status: string; tally: Tally } | null>(null);
  const m = useMutation({
    mutationFn: () => {
      const pick = (c: string) => Object.entries(choices).filter(([, v]) => v === c).map(([k]) => k);
      return api.post<{ status: string; tally: Tally }>(`${url}/items/${item.id}/votes`, { round, against: pick('against'), abstain: pick('abstain'), notVoting: pick('none') });
    },
    onSuccess: setResult,
  });
  const voters = (q.data?.voters ?? []).filter((v) => v.weight > 0 && !v.suspended && v.attendance !== 'absent');
  const current = (v: TallyVoter): Choice | 'none' => (v.fixed ? v.choice ?? 'none' : choices[v.id] ?? (v.choice ?? 'for'));
  // live count while choosing
  const sum = (c: string) => voters.filter((v) => current(v) === c).reduce((s, v) => s + v.weight, 0);
  return (
    <Modal opened onClose={onClose} title={`${round === 2 ? t('meetings.secondVote') : t('meetings.vote')} — ${item.position}. ${item.title}`} size="xl">
      {!q.data ? <PageLoader /> : result ? (
        <Stack>
          <Alert color={result.tally.adopted ? 'teal' : result.status === 'second_vote' ? 'orange' : 'red'} variant="light" title={t(`meetings.istatus.${result.status}`)}>
            {t('meetings.result', { round, for: result.tally.forVotes, against: result.tally.againstVotes, abstain: result.tally.abstainVotes, required: result.tally.required, total: result.tally.totalVotes })}
            {result.status === 'second_vote' && <Text size="sm" mt="xs">{t('meetings.secondVoteHelp')}</Text>}
          </Alert>
          <Group justify="flex-end"><Button onClick={onClose}>{t('common.close')}</Button></Group>
        </Stack>
      ) : (
        <Stack>
          <Text size="sm" c="dimmed">{t('meetings.byException')}</Text>
          <Group gap="lg">
            <Text size="sm" fw={600} c="teal">{t('meetings.choice.for')}: {sum('for')}</Text>
            <Text size="sm" fw={600} c="red">{t('meetings.choice.against')}: {sum('against')}</Text>
            <Text size="sm" fw={600}>{t('meetings.choice.abstain')}: {sum('abstain')}</Text>
            <Text size="sm" c="dimmed">{t('meetings.totalVotes', { total: q.data.tally.totalVotes, suspended: q.data.tally.suspended.length, absent: q.data.tally.absent.length })}</Text>
          </Group>
          <Table>
            <Table.Tbody>
              {voters.map((v) => (
                <Table.Tr key={v.id}>
                  <Table.Td><Text size="sm">{v.name}</Text>{v.proxyHolder && v.attendance === 'represented' && <Text size="xs" c="dimmed">{t('meetings.representedBy', { name: v.proxyHolder })}</Text>}</Table.Td>
                  <Table.Td>{v.weight}</Table.Td>
                  <Table.Td>
                    {v.fixed
                      ? <Badge variant="light">{t(`meetings.fixed.${v.fixed}`)}: {v.choice ? t(`meetings.choice.${v.choice}`) : '—'}</Badge>
                      : <SegmentedControl size="xs" value={current(v)} onChange={(x) => setChoices({ ...choices, [v.id]: x as Choice | 'none' })}
                          data={[{ value: 'for', label: t('meetings.choice.for') }, { value: 'against', label: t('meetings.choice.against') }, { value: 'abstain', label: t('meetings.choice.abstain') }, { value: 'none', label: t('meetings.notVoting') }]} />}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <ErrorAlert error={m.error} />
          <Group justify="flex-end"><Button onClick={() => m.mutate()} loading={m.isPending}>{t('meetings.recordVote')}</Button></Group>
        </Stack>
      )}
    </Modal>
  );
}

function CloseModal({ url, onClose }: { url: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [f, setF] = useState({ notes: '', language: 'fr', notify: true });
  const [result, setResult] = useState<{ toNotify: number; emailed: number; toPost: number } | null>(null);
  const m = useMutation({ mutationFn: () => api.post<typeof result>(`${url}/close`, f), onSuccess: setResult });
  return (
    <Modal opened onClose={onClose} title={t('meetings.close')} size="lg">
      {result ? (
        <Stack>
          <Alert color="teal" variant="light">{t('meetings.closed', result)}</Alert>
          {result.toPost > 0 && <Text size="sm">{t('meetings.notifyPostHint')}</Text>}
          <Group justify="flex-end"><Button onClick={onClose}>{t('common.close')}</Button></Group>
        </Stack>
      ) : (
        <Stack>
          <Text size="sm">{t('meetings.closeHelp')}</Text>
          <Textarea label={t('meetings.notes')} autosize minRows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.currentTarget.value })} />
          <SegmentedControl value={f.language} onChange={(language) => setF({ ...f, language })} data={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
          <Checkbox label={t('meetings.notify')} checked={f.notify} onChange={(e) => setF({ ...f, notify: e.currentTarget.checked })} />
          <ErrorAlert error={m.error} />
          <Group justify="flex-end"><Button color="teal" onClick={() => m.mutate()} loading={m.isPending}>{t('meetings.closeAndShare')}</Button></Group>
        </Stack>
      )}
    </Modal>
  );
}

// ================================================================ residents' portal
interface PortalMeeting {
  id: string; voter_id: string; number: number; kind: string; title: string; starts_at: string; location: string | null; video_url: string | null; status: Status; ref: string; property_name: string;
  weight: number; suspended: boolean; suspended_reason: string | null; notice_ack_at: string | null; remote_voting: boolean; remote_cutoff_at: string | null; minutes_document_id: string | null;
  items: { id: string; position: number; title: string; body: string | null; majority: Majority; keyName: string | null; status: string | null }[];
  documents: { id: string; title: string }[]; votes: { item_id: string; choice: Choice; receipt_code: string; cast_at: string }[];
  proxy: { id: string; holder_name: string; instructions: Record<string, Choice> } | null; holders: { id: string; ref: string; name: string }[];
  remoteOpen: boolean; proxyOpen: boolean;
}
const localTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || MU;

export function PortalMeetings() {
  const { t, i18n } = useTranslation();
  const notify = useNotify();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['r-meetings'], queryFn: () => api.get<PortalMeeting[]>('/api/r/meetings') });
  const [ballot, setBallot] = useState<PortalMeeting | null>(null);
  const [proxy, setProxy] = useState<PortalMeeting | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['r-meetings'] });
  const ack = useMutation({ mutationFn: (m: PortalMeeting) => api.post(`/api/r/meetings/${m.id}/ack`, { voterId: m.voter_id }), onSuccess: refresh, onError: notify.error });
  const revoke = useMutation({ mutationFn: (m: PortalMeeting) => api.post(`/api/r/meetings/${m.id}/proxy/revoke`, { voterId: m.voter_id }), onSuccess: refresh, onError: notify.error });
  if (q.isLoading) return <PageLoader />;
  const tz = localTz();
  const abroad = tz !== MU;
  return (
    <Stack>
      <ErrorAlert error={q.error} />
      {!q.data?.length && <Text c="dimmed">{t('portal.noMeetings')}</Text>}
      {(q.data ?? []).map((m) => (
        <Card key={m.voter_id} withBorder>
          <Stack gap="xs">
            <Group justify="space-between">
              <Title order={4}>{m.title}</Title>
              <Badge variant="light" color={STATUS_COLOR[m.status]}>{t(`meetings.status.${m.status}`)}</Badge>
            </Group>
            <Text size="sm">{m.property_name} · {t('property.unit')} {m.ref} · {t('portal.yourVotes', { n: m.weight })}</Text>
            <Text size="sm" fw={500}>{when(m.starts_at, i18n.language)} ({t('meetings.mu')})</Text>
            {abroad && <Text size="sm" c="blue">{t('portal.yourTime', { time: when(m.starts_at, i18n.language, tz), tz })}</Text>}
            {m.location && <Text size="sm">{m.location}</Text>}
            {m.video_url && <Anchor size="sm" href={m.video_url} target="_blank">{t('meetings.videoUrl')}</Anchor>}
            {m.suspended && <Alert color="red" variant="light">{t('portal.suspended', { reason: m.suspended_reason })}</Alert>}
            <Text size="sm" fw={600} mt="xs">{t('meetings.tabAgenda')}</Text>
            {m.items.map((i) => (
              <Group key={i.id} justify="space-between" wrap="nowrap" align="flex-start">
                <Stack gap={0} style={{ flex: 1 }}>
                  <Text size="sm">{i.position}. {i.title}</Text>
                  {i.body && <Text size="xs" c="dimmed">{i.body}</Text>}
                </Stack>
                {i.status && i.majority !== 'none' ? <Badge size="sm" variant="light" color={STATUS_COLOR[i.status]}>{t(`meetings.istatus.${i.status}`)}</Badge>
                  : m.votes.find((v) => v.item_id === i.id) ? <Badge size="sm" variant="outline">{t(`meetings.choice.${m.votes.find((v) => v.item_id === i.id)!.choice}`)}</Badge>
                  : i.majority !== 'none' ? <MajorityBadge m={i.majority} /> : null}
              </Group>
            ))}
            {(m.documents.length > 0 || m.minutes_document_id) && (
              <Group gap="md">
                {m.documents.map((x) => <Anchor key={x.id} size="sm" href={`/api/r/documents/${x.id}/download`} target="_blank">{x.title}</Anchor>)}
                {m.minutes_document_id && <Anchor size="sm" fw={600} href={`/api/r/documents/${m.minutes_document_id}/download`} target="_blank">{t('meetings.minutesPdf')}</Anchor>}
              </Group>
            )}
            <Anchor size="sm" href={`/api/r/meetings/${m.id}/notice.pdf?voterId=${m.voter_id}`} target="_blank">{t('meetings.noticePdf')}</Anchor>
            {m.votes.length > 0 && <Alert variant="light" color="teal">{t('portal.voted', { receipt: m.votes[0]!.receipt_code, when: when(m.votes[0]!.cast_at, i18n.language, tz) })}</Alert>}
            {m.proxy && (
              <Alert variant="light" color="blue">
                {t('portal.proxyGiven', { name: m.proxy.holder_name })}
                {m.proxyOpen && <Anchor size="sm" ml="sm" onClick={() => revoke.mutate(m)}>{t('meetings.revoke')}</Anchor>}
              </Alert>
            )}
            <Group>
              {m.status === 'convened' && !m.notice_ack_at && <Button variant="light" onClick={() => ack.mutate(m)}>{t('portal.ack')}</Button>}
              {m.notice_ack_at && m.status === 'convened' && <Badge variant="light" color="teal">{t('meetings.acknowledged')}</Badge>}
              {m.remoteOpen && !m.proxy && <Button onClick={() => setBallot(m)}>{m.votes.length ? t('portal.changeVote') : t('portal.voteRemote')}</Button>}
              {m.proxyOpen && !m.votes.length && !m.proxy && <Button variant="default" onClick={() => setProxy(m)}>{t('portal.giveProxy')}</Button>}
            </Group>
            {m.remoteOpen && <Text size="xs" c="dimmed">{t('portal.remoteUntil', { time: when(m.remote_cutoff_at, i18n.language, tz) })}</Text>}
          </Stack>
        </Card>
      ))}
      {ballot && <BallotModal m={ballot} onClose={() => { setBallot(null); refresh(); }} />}
      {proxy && <PortalProxyModal m={proxy} onClose={() => { setProxy(null); refresh(); }} />}
    </Stack>
  );
}

function CodeStep({ m, purpose, onSubmit, pending, error, disabled }: { m: PortalMeeting; purpose: 'ballot' | 'proxy'; onSubmit: (code: string) => void; pending: boolean; error: unknown; disabled: boolean }) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const send = useMutation({ mutationFn: () => api.post<{ sentTo: string }>(`/api/r/meetings/${m.id}/code`, { voterId: m.voter_id, purpose }), onSuccess: (r) => setSentTo(r.sentTo) });
  return (
    <Stack gap="xs">
      {!sentTo ? (
        <Button onClick={() => send.mutate()} loading={send.isPending} disabled={disabled}>{t('portal.sendCode')}</Button>
      ) : (
        <>
          <Text size="sm">{t('portal.codeSent', { to: sentTo })}</Text>
          <Group align="flex-end">
            <TextInput label={t('portal.code')} value={code} onChange={(e) => setCode(e.currentTarget.value.replace(/\D/g, '').slice(0, 6))} w={140} inputMode="numeric" />
            <Button onClick={() => onSubmit(code)} loading={pending} disabled={code.length !== 6 || disabled}>{t('portal.confirm')}</Button>
            <Anchor size="sm" onClick={() => send.mutate()}>{t('portal.resend')}</Anchor>
          </Group>
        </>
      )}
      <ErrorAlert error={send.error ?? error} />
    </Stack>
  );
}

function BallotModal({ m, onClose }: { m: PortalMeeting; onClose: () => void }) {
  const { t } = useTranslation();
  const items = m.items.filter((i) => i.majority !== 'none');
  const [choices, setChoices] = useState<Record<string, Choice>>(Object.fromEntries(m.votes.map((v) => [v.item_id, v.choice])));
  const [done, setDone] = useState<{ receipt: string } | null>(null);
  const s = useMutation({ mutationFn: (code: string) => api.post<{ receipt: string }>(`/api/r/meetings/${m.id}/ballot`, { voterId: m.voter_id, code, timeZone: localTz(), choices }), onSuccess: setDone });
  const complete = items.every((i) => choices[i.id]);
  return (
    <Modal opened onClose={onClose} title={t('portal.voteRemote')} size="lg">
      {done ? (
        <Stack>
          <Alert color="teal" variant="light">{t('portal.ballotDone', { receipt: done.receipt })}</Alert>
          <Group justify="flex-end"><Button onClick={onClose}>{t('common.close')}</Button></Group>
        </Stack>
      ) : (
        <Stack>
          <Text size="sm" c="dimmed">{t('portal.ballotHelp')}</Text>
          {items.map((i) => (
            <Stack key={i.id} gap={4}>
              <Text size="sm" fw={500}>{i.position}. {i.title}</Text>
              {i.body && <Text size="xs" c="dimmed">{i.body}</Text>}
              <SegmentedControl value={choices[i.id] ?? ''} onChange={(x) => setChoices({ ...choices, [i.id]: x as Choice })}
                data={[{ value: 'for', label: t('meetings.choice.for') }, { value: 'against', label: t('meetings.choice.against') }, { value: 'abstain', label: t('meetings.choice.abstain') }]} />
            </Stack>
          ))}
          <CodeStep m={m} purpose="ballot" onSubmit={(code) => s.mutate(code)} pending={s.isPending} error={s.error} disabled={!complete} />
        </Stack>
      )}
    </Modal>
  );
}

function PortalProxyModal({ m, onClose }: { m: PortalMeeting; onClose: () => void }) {
  const { t } = useTranslation();
  const [holderVoterId, setHolder] = useState<string | null>(null);
  const [holderName, setName] = useState('');
  const [instructions, setInstructions] = useState<Record<string, Choice>>({});
  const s = useMutation({ mutationFn: (code: string) => api.post(`/api/r/meetings/${m.id}/proxy`, { voterId: m.voter_id, code, holderVoterId, holderName: holderVoterId ? null : holderName, instructions }), onSuccess: onClose });
  return (
    <Modal opened onClose={onClose} title={t('portal.giveProxy')} size="lg">
      <Stack>
        <Text size="sm" c="dimmed">{t('portal.proxyHelp')}</Text>
        <Select label={t('meetings.holderOwner')} data={m.holders.map((h) => ({ value: h.id, label: `${h.ref} — ${h.name}` }))} value={holderVoterId} onChange={setHolder} searchable clearable />
        {!holderVoterId && <TextInput label={t('meetings.holderName')} value={holderName} onChange={(e) => setName(e.currentTarget.value)} />}
        <InstructionsInput items={m.items} value={instructions} onChange={setInstructions} />
        <CodeStep m={m} purpose="proxy" onSubmit={(code) => s.mutate(code)} pending={s.isPending} error={s.error} disabled={!holderVoterId && holderName.trim().length < 2} />
      </Stack>
    </Modal>
  );
}

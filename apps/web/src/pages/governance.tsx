import {
  Alert, Anchor, Badge, Button, Card, Drawer, Group, Modal, NumberInput, Paper, SegmentedControl, Select, SimpleGrid, Stack, Table, Tabs, Text, Textarea, TextInput, Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useSearchParams } from 'react-router';
import { api, formatDate, formatRs } from '../api';
import { ErrorAlert, PageLoader, useNotify } from '../ui';
import { when } from './meetings';

// ---------------------------------------------------------------- shared
type Severity = 'critical' | 'warning' | 'info';
export interface LegalAlert {
  key: string; code: string; severity: Severity; propertyId: string; propertyName: string; date: string | null; days: number | null;
  params: Record<string, string | number | null>; tab: string;
}
const SEV_COLOR: Record<Severity, string> = { critical: 'red', warning: 'orange', info: 'blue' };
type Opinion = 'favourable' | 'unfavourable' | 'abstain';
const OPINION_COLOR: Record<Opinion, string> = { favourable: 'teal', unfavourable: 'red', abstain: 'gray' };

/** "2026-12-04" → "04/12/2026" */
export function day(iso: string | null | undefined) {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}
function addYears(iso: string, years: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return `${y + years}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
const toCents = (v: number | string | '') => (v === '' || v === null ? null : Math.round(Number(v) * 100));
const fromCents = (c: number | null) => (c === null ? '' : c / 100);

function useAlertText() {
  const { t, i18n } = useTranslation();
  return (a: LegalAlert) => {
    let code = a.code;
    if (code === 'mandate_missing' && a.params.next) code = 'mandate_missing_next';
    if (code === 'mandate_expiring' && a.params.meeting) code = 'mandate_expiring_meeting';
    if (code === 'agm_overdue' && !a.params.last) code = 'agm_never';
    const n = a.days === null ? 0 : Math.abs(a.days);
    const whenText = a.days === null ? '' : a.days > 0 ? t('alerts.inDays', { n }) : a.days === 0 ? t('alerts.today') : t('alerts.daysAgo', { n });
    return t(`alerts.code.${code}`, {
      ...a.params, date: day(a.date), next: day(a.params.next as string), last: day(a.params.last as string), meeting: day(a.params.meeting as string),
      cover: a.params.cover ? (i18n.language.startsWith('fr') ? t(`gov.cover.${a.params.cover}`).toLowerCase() : t(`gov.cover.${a.params.cover}`)) : '', count: a.params.n, when: whenText,
    });
  };
}

export function AlertList({ alerts, showProperty, empty }: { alerts: LegalAlert[]; showProperty?: boolean; empty?: string }) {
  const { t } = useTranslation();
  const text = useAlertText();
  if (!alerts.length) return <Text size="sm" c="teal">{empty ?? t('alerts.none')}</Text>;
  return (
    <Stack gap={6}>
      {alerts.map((a) => (
        <Group key={`${a.propertyId}-${a.key}`} gap="sm" wrap="nowrap" align="flex-start">
          <Badge w={140} color={SEV_COLOR[a.severity]} variant="light" style={{ flexShrink: 0 }}>{t(`alerts.severity.${a.severity}`)}</Badge>
          <Text size="sm" style={{ flex: 1 }}>
            {showProperty && <Anchor component={Link} to={`/app/properties/${a.propertyId}?tab=${a.tab}`} fw={600}>{a.propertyName}</Anchor>}
            {showProperty && ' — '}{text(a)}
          </Text>
        </Group>
      ))}
    </Stack>
  );
}

/** Legal alerts of all the properties (RPT-03). */
export function AlertsPage() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['alerts'], queryFn: () => api.get<{ alerts: LegalAlert[]; counts: Record<Severity, number> }>('/api/t/alerts') });
  if (q.isLoading) return <PageLoader />;
  return (
    <Stack>
      <Title order={2}>{t('alerts.title')}</Title>
      <Text size="sm" c="dimmed" maw={760}>{t('alerts.help', { lead: 90 })}</Text>
      <ErrorAlert error={q.error} />
      {q.data && <Text size="sm" fw={500}>{t('alerts.counts', q.data.counts)}</Text>}
      {q.data && <Card withBorder><AlertList alerts={q.data.alerts} showProperty /></Card>}
    </Stack>
  );
}

/** Short summary on the dashboard. */
export function AlertsBanner() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['alerts'], queryFn: () => api.get<{ alerts: LegalAlert[]; counts: Record<Severity, number> }>('/api/t/alerts') });
  if (!q.data || q.data.alerts.length === 0) return null;
  const c = q.data.counts;
  return (
    <Alert color={c.critical ? 'red' : c.warning ? 'orange' : 'blue'} variant="light" title={t('alerts.title')}>
      <Group justify="space-between">
        <Text size="sm">{t('alerts.counts', c)}</Text>
        <Anchor component={Link} to="/app/alerts" size="sm">{t('alerts.open')}</Anchor>
      </Group>
    </Alert>
  );
}

// ---------------------------------------------------------------- staff: governance tab
interface Member {
  id: string; role: 'chair' | 'member'; elected_on: string; term_ends_on: string | null; status: 'active' | 'ended'; ended_on: string | null; end_reason: string | null;
  resident_id: string; meeting_number: number | null; full_name: string; email: string | null; user_id: string | null; resident_status: string; ref: string;
}
interface Mandate {
  id: string; syndic_name: string; start_on: string; end_on: string; appointed_on: string | null; meeting_id: string | null; meeting_number: number | null;
  fee_cents: number | null; notes: string | null; document_id: string | null; document_title: string | null; status: 'active' | 'cancelled'; cancel_reason: string | null;
}
interface Policy {
  id: string; cover: string; insurer: string; policy_number: string | null; broker: string | null; start_on: string; end_on: string; sum_insured_cents: number | null;
  premium_cents: number | null; notes: string | null; document_id: string | null; document_title: string | null; status: 'active' | 'cancelled'; cancel_reason: string | null;
}
interface TopicRow { id: string; number: number; kind: 'discussion' | 'opinion'; title: string; status: 'open' | 'closed'; opinion_due_on: string | null; author_name: string; author_kind: string; created_at: string; comments: number; opinions: number }
interface Gov {
  today: string; alertLeadDays: number; maxMandateYears: number; defaultSyndic: string; members: Member[];
  owners: { id: string; full_name: string; email: string | null; user_id: string | null; ref: string }[];
  mandates: Mandate[]; policies: Policy[]; meetings: { id: string; number: number; title: string; starts_at: string; status: string }[];
  documents: { id: string; title: string; category: string; visibility: string }[]; topics: TopicRow[]; alerts: LegalAlert[];
}

function Section({ title, help, action, children }: { title: string; help?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs" align="flex-start">
        <div>
          <Title order={4}>{title}</Title>
          {help && <Text size="sm" c="dimmed" maw={680}>{help}</Text>}
        </div>
        {action}
      </Group>
      {children}
    </Card>
  );
}

function PromptModal({ title, label, withDate, onClose, onSubmit, pending }: { title: string; label: string; withDate?: string; onClose: () => void; onSubmit: (text: string, date: string) => void; pending: boolean }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  return (
    <Modal opened onClose={onClose} title={title}>
      <Stack>
        {withDate && <TextInput type="date" label={withDate} value={date} onChange={(e) => setDate(e.currentTarget.value)} />}
        <Textarea label={label} autosize minRows={2} value={text} onChange={(e) => setText(e.currentTarget.value)} />
        <Group justify="flex-end"><Button color="red" disabled={text.trim().length < 2} loading={pending} onClick={() => onSubmit(text.trim(), date)}>{t('common.confirm')}</Button></Group>
      </Stack>
    </Modal>
  );
}

export function GovernanceTab({ propertyId, role }: { propertyId: string; role: string }) {
  const { t } = useTranslation();
  const canEdit = role === 'manager_admin' || role === 'property_officer';
  const [params, setParams] = useSearchParams();
  const [mandate, setMandate] = useState<Mandate | 'new' | null>(null);
  const [policy, setPolicy] = useState<Policy | 'new' | null>(null);
  const [addMember, setAddMember] = useState(false);
  const [newTopic, setNewTopic] = useState(false);
  const [settings, setSettings] = useState(false);
  const [cancel, setCancel] = useState<{ kind: 'mandate' | 'policy' | 'member'; id: string } | null>(null);
  const topic = params.get('topic');
  const setTopic = (id: string | null) => { const p = new URLSearchParams(params); if (id) p.set('topic', id); else p.delete('topic'); setParams(p, { replace: true }); };
  const qc = useQueryClient();
  const notify = useNotify();
  const q = useQuery({ queryKey: ['governance', propertyId], queryFn: () => api.get<Gov>(`/api/t/properties/${propertyId}/governance`) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['governance', propertyId] }); void qc.invalidateQueries({ queryKey: ['alerts'] }); };
  const end = useMutation({
    mutationFn: ({ text, date }: { text: string; date: string }) => {
      const c = cancel!;
      const base = `/api/t/properties/${propertyId}`;
      if (c.kind === 'member') return api.post(`${base}/council/${c.id}/end`, { endedOn: date, reason: text });
      return api.post(`${base}/${c.kind === 'mandate' ? 'mandates' : 'insurance'}/${c.id}/cancel`, { reason: text });
    },
    onSuccess: () => { setCancel(null); refresh(); },
    onError: notify.error,
  });
  if (q.isLoading) return <PageLoader />;
  if (!q.data) return <ErrorAlert error={q.error} />;
  const g = q.data;
  const mandateState = (m: Mandate) => m.status === 'cancelled' ? 'cancelled' : m.end_on < g.today ? 'past' : m.start_on > g.today ? 'future' : 'current';
  const stateColor: Record<string, string> = { current: 'teal', future: 'blue', past: 'gray', cancelled: 'red' };

  return (
    <Stack>
      <Text size="sm" c="dimmed">{t('gov.intro')}</Text>
      <Section title={t('alerts.thisProperty')} action={role === 'manager_admin' && <Button size="xs" variant="default" onClick={() => setSettings(true)}>{t('alerts.settings')}</Button>}>
        <AlertList alerts={g.alerts} />
      </Section>

      <Section title={t('gov.mandates')} help={t('gov.mandatesHelp')} action={canEdit && <Button size="xs" onClick={() => setMandate('new')}>{t('gov.newMandate')}</Button>}>
        {g.mandates.length === 0 ? <Text size="sm" c="dimmed">{t('gov.none')}</Text> : (
          <Table.ScrollContainer minWidth={700}>
            <Table>
              <Table.Thead><Table.Tr><Table.Th>{t('gov.syndic')}</Table.Th><Table.Th>{t('gov.period')}</Table.Th><Table.Th>{t('gov.meeting')}</Table.Th><Table.Th>{t('gov.fee')}</Table.Th><Table.Th>{t('gov.document')}</Table.Th><Table.Th /><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {g.mandates.map((m) => (
                  <Table.Tr key={m.id} style={{ opacity: m.status === 'cancelled' ? 0.5 : 1 }}>
                    <Table.Td>{m.syndic_name}{m.notes && <Text size="xs" c="dimmed">{m.notes}</Text>}</Table.Td>
                    <Table.Td>{day(m.start_on)} → {day(m.end_on)}</Table.Td>
                    <Table.Td>{m.meeting_number ? t('gov.meetingN', { n: m.meeting_number }) : day(m.appointed_on)}</Table.Td>
                    <Table.Td>{m.fee_cents !== null ? formatRs(m.fee_cents) : '—'}</Table.Td>
                    <Table.Td>{m.document_id ? <Anchor size="sm" href={`/api/t/properties/${propertyId}/documents/${m.document_id}/download`}>{m.document_title}</Anchor> : '—'}</Table.Td>
                    <Table.Td miw={100}><Badge variant="light" color={stateColor[mandateState(m)]}>{t(`gov.${mandateState(m)}`)}</Badge>{m.cancel_reason && <Text size="xs" c="dimmed">{m.cancel_reason}</Text>}</Table.Td>
                    <Table.Td ta="right">{canEdit && m.status === 'active' && (
                      <Group gap={4} justify="flex-end" wrap="nowrap">
                        <Button size="xs" variant="subtle" onClick={() => setMandate(m)}>{t('common.edit')}</Button>
                        <Button size="xs" variant="subtle" color="red" onClick={() => setCancel({ kind: 'mandate', id: m.id })}>{t('gov.cancel')}</Button>
                      </Group>
                    )}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Section>

      <Section title={t('gov.insurance')} help={t('gov.insuranceHelp')} action={canEdit && <Button size="xs" onClick={() => setPolicy('new')}>{t('gov.newPolicy')}</Button>}>
        {g.policies.length === 0 ? <Text size="sm" c="dimmed">{t('gov.none')}</Text> : (
          <Table.ScrollContainer minWidth={760}>
            <Table>
              <Table.Thead><Table.Tr><Table.Th>{t('gov.coverLabel')}</Table.Th><Table.Th>{t('gov.insurer')}</Table.Th><Table.Th>{t('gov.period')}</Table.Th><Table.Th>{t('gov.sumInsured')}</Table.Th><Table.Th>{t('gov.premium')}</Table.Th><Table.Th /><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {g.policies.map((p) => {
                  const st = p.status === 'cancelled' ? 'cancelled' : p.end_on < g.today ? 'past' : p.start_on > g.today ? 'future' : 'current';
                  return (
                    <Table.Tr key={p.id} style={{ opacity: p.status === 'cancelled' ? 0.5 : 1 }}>
                      <Table.Td>{t(`gov.cover.${p.cover}`)}</Table.Td>
                      <Table.Td>{p.insurer}<Text size="xs" c="dimmed">{[p.policy_number, p.broker].filter(Boolean).join(' · ')}</Text>
                        {p.document_id && <Anchor size="xs" href={`/api/t/properties/${propertyId}/documents/${p.document_id}/download`}>{p.document_title}</Anchor>}</Table.Td>
                      <Table.Td>{day(p.start_on)} → {day(p.end_on)}</Table.Td>
                      <Table.Td>{p.sum_insured_cents !== null ? formatRs(p.sum_insured_cents) : '—'}</Table.Td>
                      <Table.Td>{p.premium_cents !== null ? formatRs(p.premium_cents) : '—'}</Table.Td>
                      <Table.Td miw={100}><Badge variant="light" color={stateColor[st]}>{t(`gov.${st}`)}</Badge></Table.Td>
                      <Table.Td ta="right">{canEdit && p.status === 'active' && (
                        <Group gap={4} justify="flex-end" wrap="nowrap">
                          <Button size="xs" variant="subtle" onClick={() => setPolicy(p)}>{t('common.edit')}</Button>
                          <Button size="xs" variant="subtle" color="red" onClick={() => setCancel({ kind: 'policy', id: p.id })}>{t('gov.cancel')}</Button>
                        </Group>
                      )}</Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Section>

      <Section title={t('gov.council')} help={t('gov.councilHelp')} action={canEdit && <Button size="xs" onClick={() => setAddMember(true)}>{t('gov.addMember')}</Button>}>
        {g.members.length === 0 ? <Text size="sm" c="dimmed">{t('gov.none')}</Text> : (
          <Table.ScrollContainer minWidth={700}>
            <Table>
              <Table.Thead><Table.Tr><Table.Th>{t('gov.owner')}</Table.Th><Table.Th>{t('gov.roleLabel')}</Table.Th><Table.Th>{t('gov.electedOn')}</Table.Th><Table.Th>{t('gov.termEndsOn')}</Table.Th><Table.Th>{t('gov.portal')}</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {g.members.map((m) => (
                  <Table.Tr key={m.id} style={{ opacity: m.status === 'ended' ? 0.5 : 1 }}>
                    <Table.Td>{m.full_name}<Text size="xs" c="dimmed">{m.ref}</Text></Table.Td>
                    <Table.Td><Badge variant="light" color={m.role === 'chair' ? 'grape' : 'gray'}>{t(`gov.role.${m.role}`)}</Badge></Table.Td>
                    <Table.Td>{day(m.elected_on)}{m.meeting_number && <Text size="xs" c="dimmed">{t('gov.meetingN', { n: m.meeting_number })}</Text>}</Table.Td>
                    <Table.Td>{day(m.term_ends_on)}</Table.Td>
                    <Table.Td>
                      {m.status === 'ended' ? <Text size="xs">{t('gov.ended')} {day(m.ended_on)}<br />{m.end_reason}</Text>
                        : m.resident_status !== 'active' ? <Badge color="red" variant="light">{t('gov.leftOwner')}</Badge>
                          : <Badge color={m.user_id ? 'teal' : 'gray'} variant="light">{t(m.user_id ? 'gov.registered' : 'gov.notRegistered')}</Badge>}
                    </Table.Td>
                    <Table.Td ta="right">{canEdit && m.status === 'active' && <Button size="xs" variant="subtle" color="red" onClick={() => setCancel({ kind: 'member', id: m.id })}>{t('gov.endSeat')}</Button>}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Section>

      <Section title={t('gov.topics')} help={t('gov.topicsHelp')} action={canEdit && <Button size="xs" onClick={() => setNewTopic(true)}>{t('gov.newTopic')}</Button>}>
        <TopicTable topics={g.topics} onOpen={setTopic} />
      </Section>

      {mandate && <MandateModal propertyId={propertyId} g={g} mandate={mandate === 'new' ? null : mandate} onClose={() => setMandate(null)} onDone={refresh} />}
      {policy && <PolicyModal propertyId={propertyId} g={g} policy={policy === 'new' ? null : policy} onClose={() => setPolicy(null)} onDone={refresh} />}
      {addMember && <MemberModal propertyId={propertyId} g={g} onClose={() => setAddMember(false)} onDone={refresh} />}
      {newTopic && <NewTopicModal propertyId={propertyId} g={g} onClose={() => setNewTopic(false)} onDone={(id) => { refresh(); setTopic(id); }} />}
      {settings && <SettingsModal propertyId={propertyId} lead={g.alertLeadDays} onClose={() => setSettings(false)} onDone={refresh} />}
      {cancel && (
        <PromptModal title={cancel.kind === 'member' ? t('gov.endSeat') : t('gov.cancel')} label={t('gov.cancelReason')} withDate={cancel.kind === 'member' ? t('gov.endedOn') : undefined}
          pending={end.isPending} onClose={() => setCancel(null)} onSubmit={(text, date) => end.mutate({ text, date })} />
      )}
      <Drawer opened={!!topic} onClose={() => setTopic(null)} position="right" size="xl" title={t('gov.topics')}>
        {topic && <StaffTopic propertyId={propertyId} topicId={topic} canEdit={canEdit} onChanged={refresh} />}
      </Drawer>
    </Stack>
  );
}

function SettingsModal({ propertyId, lead, onClose, onDone }: { propertyId: string; lead: number; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const [v, setV] = useState<number | string>(lead);
  const save = useMutation({
    mutationFn: () => api.put(`/api/t/properties/${propertyId}/governance/settings`, { alertLeadDays: Number(v) }),
    onSuccess: () => { onDone(); onClose(); }, onError: notify.error,
  });
  return (
    <Modal opened onClose={onClose} title={t('alerts.settings')}>
      <Stack>
        <NumberInput label={t('alerts.leadDays')} min={7} max={365} value={v} onChange={setV} />
        <Group justify="flex-end"><Button loading={save.isPending} onClick={() => save.mutate()}>{t('common.save')}</Button></Group>
      </Stack>
    </Modal>
  );
}

function MandateModal({ propertyId, g, mandate, onClose, onDone }: { propertyId: string; g: Gov; mandate: Mandate | null; onClose: () => void; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const notify = useNotify();
  const [f, setF] = useState({
    syndicName: mandate?.syndic_name ?? g.defaultSyndic, startOn: mandate?.start_on ?? '', endOn: mandate?.end_on ?? '', appointedOn: mandate?.appointed_on ?? '',
    meetingId: mandate?.meeting_id ?? null as string | null, fee: fromCents(mandate?.fee_cents ?? null) as number | string, documentId: mandate?.document_id ?? null as string | null, notes: mandate?.notes ?? '',
  });
  const set = (k: keyof typeof f) => (v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const save = useMutation({
    mutationFn: () => {
      const body = { syndicName: f.syndicName, startOn: f.startOn, endOn: f.endOn, appointedOn: f.appointedOn || null, meetingId: f.meetingId, feeCents: toCents(f.fee), documentId: f.documentId, notes: f.notes || null };
      return mandate ? api.patch(`/api/t/properties/${propertyId}/mandates/${mandate.id}`, body) : api.post(`/api/t/properties/${propertyId}/mandates`, body);
    },
    onSuccess: () => { onDone(); onClose(); }, onError: notify.error,
  });
  const max = addYears(f.startOn, g.maxMandateYears);
  return (
    <Modal opened onClose={onClose} title={mandate ? t('gov.editMandate') : t('gov.newMandate')} size="lg">
      <Stack>
        <Text size="sm" c="dimmed">{t('gov.mandatesHelp')}</Text>
        <TextInput label={t('gov.syndic')} value={f.syndicName} onChange={(e) => set('syndicName')(e.currentTarget.value)} />
        <Group grow>
          <TextInput type="date" label={t('gov.startOn')} value={f.startOn} onChange={(e) => set('startOn')(e.currentTarget.value)} />
          <TextInput type="date" label={t('gov.endOn')} value={f.endOn} max={max || undefined} onChange={(e) => set('endOn')(e.currentTarget.value)}
            description={max ? t('gov.maxEnd', { date: day(max) }) : undefined} error={max && f.endOn > max ? t('errors.mandate_too_long', { max: day(max) }) : undefined} />
        </Group>
        <Group grow>
          <Select clearable label={t('gov.meeting')} value={f.meetingId} onChange={set('meetingId')}
            data={g.meetings.map((m) => ({ value: m.id, label: `${t('gov.meetingN', { n: m.number })} — ${when(m.starts_at, i18n.language)}` }))} />
          <TextInput type="date" label={t('gov.appointedOn')} value={f.appointedOn} onChange={(e) => set('appointedOn')(e.currentTarget.value)} />
        </Group>
        <Group grow>
          <NumberInput label={t('gov.fee')} min={0} decimalScale={2} thousandSeparator="," value={f.fee} onChange={set('fee')} />
          <Select clearable searchable label={t('gov.document')} value={f.documentId} onChange={set('documentId')} data={g.documents.map((d) => ({ value: d.id, label: d.title }))} />
        </Group>
        <Textarea label={t('gov.notes')} autosize minRows={2} value={f.notes} onChange={(e) => set('notes')(e.currentTarget.value)} />
        <Group justify="flex-end"><Button loading={save.isPending} disabled={!f.startOn || !f.endOn || f.syndicName.trim().length < 2} onClick={() => save.mutate()}>{t('common.save')}</Button></Group>
      </Stack>
    </Modal>
  );
}

function PolicyModal({ propertyId, g, policy, onClose, onDone }: { propertyId: string; g: Gov; policy: Policy | null; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const [f, setF] = useState({
    cover: policy?.cover ?? 'multirisk', insurer: policy?.insurer ?? '', policyNumber: policy?.policy_number ?? '', broker: policy?.broker ?? '',
    startOn: policy?.start_on ?? '', endOn: policy?.end_on ?? '', sum: fromCents(policy?.sum_insured_cents ?? null) as number | string, premium: fromCents(policy?.premium_cents ?? null) as number | string,
    documentId: policy?.document_id ?? null as string | null, notes: policy?.notes ?? '',
  });
  const set = (k: keyof typeof f) => (v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const save = useMutation({
    mutationFn: () => {
      const body = { cover: f.cover, insurer: f.insurer, policyNumber: f.policyNumber || null, broker: f.broker || null, startOn: f.startOn, endOn: f.endOn, sumInsuredCents: toCents(f.sum), premiumCents: toCents(f.premium), documentId: f.documentId, notes: f.notes || null };
      return policy ? api.patch(`/api/t/properties/${propertyId}/insurance/${policy.id}`, body) : api.post(`/api/t/properties/${propertyId}/insurance`, body);
    },
    onSuccess: () => { onDone(); onClose(); }, onError: notify.error,
  });
  return (
    <Modal opened onClose={onClose} title={policy ? t('gov.editPolicy') : t('gov.newPolicy')} size="lg">
      <Stack>
        <Group grow>
          <Select allowDeselect={false} label={t('gov.coverLabel')} value={f.cover} onChange={set('cover')} data={['multirisk', 'building', 'liability', 'lift', 'other'].map((c) => ({ value: c, label: t(`gov.cover.${c}`) }))} />
          <TextInput label={t('gov.insurer')} value={f.insurer} onChange={(e) => set('insurer')(e.currentTarget.value)} />
        </Group>
        <Group grow>
          <TextInput label={t('gov.policyNumber')} value={f.policyNumber} onChange={(e) => set('policyNumber')(e.currentTarget.value)} />
          <TextInput label={t('gov.broker')} value={f.broker} onChange={(e) => set('broker')(e.currentTarget.value)} />
        </Group>
        <Group grow>
          <TextInput type="date" label={t('gov.startOn')} value={f.startOn} onChange={(e) => set('startOn')(e.currentTarget.value)} />
          <TextInput type="date" label={t('gov.endOn')} value={f.endOn} onChange={(e) => set('endOn')(e.currentTarget.value)} />
        </Group>
        <Group grow>
          <NumberInput label={t('gov.sumInsured')} min={0} decimalScale={2} thousandSeparator="," value={f.sum} onChange={set('sum')} />
          <NumberInput label={t('gov.premium')} min={0} decimalScale={2} thousandSeparator="," value={f.premium} onChange={set('premium')} />
        </Group>
        <Select clearable searchable label={t('gov.document')} value={f.documentId} onChange={set('documentId')} data={g.documents.map((d) => ({ value: d.id, label: d.title }))} />
        <Textarea label={t('gov.notes')} autosize minRows={2} value={f.notes} onChange={(e) => set('notes')(e.currentTarget.value)} />
        <Group justify="flex-end"><Button loading={save.isPending} disabled={!f.startOn || !f.endOn || f.insurer.trim().length < 2} onClick={() => save.mutate()}>{t('common.save')}</Button></Group>
      </Stack>
    </Modal>
  );
}

function MemberModal({ propertyId, g, onClose, onDone }: { propertyId: string; g: Gov; onClose: () => void; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const notify = useNotify();
  const [f, setF] = useState({ residentId: null as string | null, role: 'member', electedOn: g.today, termEndsOn: '', meetingId: null as string | null });
  const set = (k: keyof typeof f) => (v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const owner = g.owners.find((o) => o.id === f.residentId);
  const save = useMutation({
    mutationFn: () => api.post(`/api/t/properties/${propertyId}/council`, { residentId: f.residentId, role: f.role, electedOn: f.electedOn, termEndsOn: f.termEndsOn || null, meetingId: f.meetingId }),
    onSuccess: () => { onDone(); onClose(); }, onError: notify.error,
  });
  return (
    <Modal opened onClose={onClose} title={t('gov.addMember')}>
      <Stack>
        <Select searchable label={t('gov.owner')} value={f.residentId} onChange={set('residentId')} data={g.owners.map((o) => ({ value: o.id, label: `${o.ref} — ${o.full_name}` }))} />
        {owner && !owner.user_id && <Alert color="orange" variant="light">{t('gov.noOwnerEmail')}</Alert>}
        <SegmentedControl value={f.role} onChange={set('role')} data={[{ value: 'member', label: t('gov.role.member') }, { value: 'chair', label: t('gov.role.chair') }]} />
        <Group grow>
          <TextInput type="date" label={t('gov.electedOn')} value={f.electedOn} onChange={(e) => set('electedOn')(e.currentTarget.value)} />
          <TextInput type="date" label={t('gov.termEndsOn')} value={f.termEndsOn} onChange={(e) => set('termEndsOn')(e.currentTarget.value)} />
        </Group>
        <Select clearable label={t('gov.meeting')} value={f.meetingId} onChange={set('meetingId')}
          data={g.meetings.map((m) => ({ value: m.id, label: `${t('gov.meetingN', { n: m.number })} — ${when(m.starts_at, i18n.language)}` }))} />
        <Group justify="flex-end"><Button loading={save.isPending} disabled={!f.residentId || !f.electedOn} onClick={() => save.mutate()}>{t('common.save')}</Button></Group>
      </Stack>
    </Modal>
  );
}

function NewTopicModal({ propertyId, g, onClose, onDone }: { propertyId: string; g: Gov; onClose: () => void; onDone: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const notify = useNotify();
  const [f, setF] = useState({ kind: 'discussion', title: '', body: '', opinionDueOn: '', meetingId: null as string | null, documentId: null as string | null });
  const set = (k: keyof typeof f) => (v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const save = useMutation({
    mutationFn: () => api.post<{ id: string; emailed: number }>(`/api/t/properties/${propertyId}/council/topics`, { ...f, opinionDueOn: f.kind === 'opinion' ? f.opinionDueOn || null : null }),
    onSuccess: (r) => { notify.ok(t('gov.emailed', { n: r.emailed })); onDone(r.id); onClose(); }, onError: notify.error,
  });
  return (
    <Modal opened onClose={onClose} title={t('gov.newTopic')} size="lg">
      <Stack>
        <SegmentedControl value={f.kind} onChange={set('kind')} data={[{ value: 'discussion', label: t('gov.kind.discussion') }, { value: 'opinion', label: t('gov.kind.opinion') }]} />
        <TextInput label={t('gov.topicTitle')} value={f.title} onChange={(e) => set('title')(e.currentTarget.value)} />
        <Textarea label={t('gov.body')} autosize minRows={4} value={f.body} onChange={(e) => set('body')(e.currentTarget.value)} />
        {f.kind === 'opinion' && <TextInput type="date" w={220} label={t('gov.opinionDue')} value={f.opinionDueOn} onChange={(e) => set('opinionDueOn')(e.currentTarget.value)} />}
        <Group grow>
          <Select clearable label={t('gov.linkMeeting')} value={f.meetingId} onChange={set('meetingId')}
            data={g.meetings.map((m) => ({ value: m.id, label: `${t('gov.meetingN', { n: m.number })} — ${when(m.starts_at, i18n.language)}` }))} />
          <Select clearable searchable label={t('gov.linkDocument')} value={f.documentId} onChange={set('documentId')}
            data={g.documents.filter((d) => d.visibility !== 'staff').map((d) => ({ value: d.id, label: d.title }))} />
        </Group>
        <Group justify="flex-end"><Button loading={save.isPending} disabled={f.title.trim().length < 3 || f.body.trim().length < 3} onClick={() => save.mutate()}>{t('gov.send')}</Button></Group>
      </Stack>
    </Modal>
  );
}

// ---------------------------------------------------------------- topics (shared by the staff and the council)
interface TopicDetail {
  topic: {
    id: string; number: number; kind: 'discussion' | 'opinion'; title: string; body: string; opinion_due_on: string | null; status: 'open' | 'closed'; outcome: string | null;
    author_kind: 'staff' | 'council'; author_name: string; created_at: string; closed_at: string | null; meeting_number: number | null; meeting_title: string | null; document_id: string | null; document_title: string | null;
  };
  comments: { id: string; author_kind: 'staff' | 'council'; author_name: string; body: string; created_at: string }[];
  opinions: { memberId: string; name: string; role: 'chair' | 'member'; ref: string; opinion: Opinion | null; comment: string | null; givenAt: string | null }[];
  summary: { favourable: number; unfavourable: number; abstain: number; waiting: number };
  memberId?: string;
}

function TopicTable({ topics, onOpen }: { topics: TopicRow[]; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  if (!topics.length) return <Text size="sm" c="dimmed">{t('gov.noTopics')}</Text>;
  return (
    <Table highlightOnHover>
      <Table.Tbody>
        {topics.map((x) => (
          <Table.Tr key={x.id} style={{ cursor: 'pointer', opacity: x.status === 'closed' ? 0.6 : 1 }} onClick={() => onOpen(x.id)}>
            <Table.Td w={50}>#{x.number}</Table.Td>
            <Table.Td>
              <Text size="sm" fw={500}>{x.title}</Text>
              <Text size="xs" c="dimmed">{t('gov.by', { name: x.author_name })} · {formatDate(x.created_at)}{x.opinion_due_on ? ` · ${t('gov.opinionDue')} ${day(x.opinion_due_on)}` : ''}</Text>
            </Table.Td>
            <Table.Td><Badge size="sm" variant="light" color={x.kind === 'opinion' ? 'grape' : 'gray'}>{t(`gov.kind.${x.kind}`)}</Badge></Table.Td>
            <Table.Td><Text size="xs">{t('gov.messages', { n: x.comments })}{x.kind === 'opinion' ? ` · ${t('gov.opinionsN', { n: x.opinions })}` : ''}</Text></Table.Td>
            <Table.Td><Badge size="sm" variant="light" color={x.status === 'open' ? 'teal' : 'gray'}>{t(`gov.${x.status}`)}</Badge></Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function Thread({ d, docUrl }: { d: TopicDetail; docUrl: (id: string) => string }) {
  const { t } = useTranslation();
  const x = d.topic;
  const tag = (k: 'staff' | 'council') => <Badge size="xs" variant="light" color={k === 'staff' ? 'blue' : 'grape'}>{t(k === 'staff' ? 'gov.staffTag' : 'gov.councilTag')}</Badge>;
  return (
    <Stack>
      <Group gap="xs">
        <Title order={4}>#{x.number} — {x.title}</Title>
        <Badge variant="light" color={x.kind === 'opinion' ? 'grape' : 'gray'}>{t(`gov.kind.${x.kind}`)}</Badge>
        <Badge variant="light" color={x.status === 'open' ? 'teal' : 'gray'}>{t(`gov.${x.status}`)}</Badge>
      </Group>
      <Paper withBorder p="sm">
        <Group gap="xs" mb={4}>{tag(x.author_kind)}<Text size="xs" c="dimmed">{x.author_name} · {formatDate(x.created_at)}</Text></Group>
        <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{x.body}</Text>
        {(x.meeting_number || x.document_id || x.opinion_due_on) && (
          <Text size="xs" c="dimmed" mt={6}>
            {x.opinion_due_on && <>{t('gov.opinionDue')} {day(x.opinion_due_on)} · </>}
            {x.meeting_number && <>{t('gov.meetingN', { n: x.meeting_number })} · </>}
            {x.document_id && <Anchor size="xs" href={docUrl(x.document_id)}>{x.document_title}</Anchor>}
          </Text>
        )}
      </Paper>
      {x.kind === 'opinion' && (
        <Card withBorder>
          <Text fw={600} size="sm">{t('gov.opinions')}</Text>
          <Text size="xs" c="dimmed" mb="xs">{t('gov.summary', d.summary)}</Text>
          <Table>
            <Table.Tbody>
              {d.opinions.map((o) => (
                <Table.Tr key={o.memberId}>
                  <Table.Td>{o.name}<Text size="xs" c="dimmed">{o.ref} · {t(`gov.role.${o.role}`)}</Text></Table.Td>
                  <Table.Td>{o.opinion ? <Badge variant="light" color={OPINION_COLOR[o.opinion]}>{t(`gov.opinion.${o.opinion}`)}</Badge> : <Text size="xs" c="dimmed">{t('gov.waiting')}</Text>}</Table.Td>
                  <Table.Td><Text size="xs">{o.comment}</Text>{o.givenAt && <Text size="xs" c="dimmed">{formatDate(o.givenAt)}</Text>}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Card>
      )}
      {d.comments.map((c) => (
        <Paper key={c.id} withBorder p="sm" bg={c.author_kind === 'staff' ? 'blue.0' : undefined}>
          <Group gap="xs" mb={4}>{tag(c.author_kind)}<Text size="xs" c="dimmed">{c.author_name} · {formatDate(c.created_at)}</Text></Group>
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{c.body}</Text>
        </Paper>
      ))}
      {x.status === 'closed' && <Alert color="gray" title={t('gov.outcome')}>{x.outcome}</Alert>}
    </Stack>
  );
}

function ReplyBox({ onSend, pending }: { onSend: (body: string, reset: () => void) => void; pending: boolean }) {
  const { t } = useTranslation();
  const [body, setBody] = useState('');
  return (
    <Stack gap="xs">
      <Textarea placeholder={t('gov.reply')} autosize minRows={2} value={body} onChange={(e) => setBody(e.currentTarget.value)} />
      <Group justify="flex-end"><Button size="xs" loading={pending} disabled={!body.trim()} onClick={() => onSend(body.trim(), () => setBody(''))}>{t('gov.send')}</Button></Group>
    </Stack>
  );
}

function StaffTopic({ propertyId, topicId, canEdit, onChanged }: { propertyId: string; topicId: string; canEdit: boolean; onChanged: () => void }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const qc = useQueryClient();
  const [closing, setClosing] = useState(false);
  const url = `/api/t/properties/${propertyId}/council/topics/${topicId}`;
  const q = useQuery({ queryKey: ['council-topic', topicId], queryFn: () => api.get<TopicDetail>(url) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['council-topic', topicId] }); onChanged(); };
  const reply = useMutation({ mutationFn: ({ body }: { body: string; reset: () => void }) => api.post(`${url}/comments`, { body }), onSuccess: (_r, v) => { v.reset(); refresh(); }, onError: notify.error });
  const close = useMutation({ mutationFn: (outcome: string) => api.post(`${url}/close`, { outcome }), onSuccess: () => { setClosing(false); refresh(); }, onError: notify.error });
  if (q.isLoading) return <PageLoader />;
  if (!q.data) return <ErrorAlert error={q.error} />;
  const open = q.data.topic.status === 'open';
  return (
    <Stack>
      <Thread d={q.data} docUrl={(id) => `/api/t/properties/${propertyId}/documents/${id}/download`} />
      {open && canEdit && <ReplyBox pending={reply.isPending} onSend={(body, reset) => reply.mutate({ body, reset })} />}
      {open && canEdit && <Group justify="flex-end"><Button variant="default" size="xs" onClick={() => setClosing(true)}>{t('gov.closeTopic')}</Button></Group>}
      {closing && <OutcomeModal pending={close.isPending} onClose={() => setClosing(false)} onSubmit={(o) => close.mutate(o)} />}
    </Stack>
  );
}

function OutcomeModal({ onClose, onSubmit, pending }: { onClose: () => void; onSubmit: (o: string) => void; pending: boolean }) {
  const { t } = useTranslation();
  const [v, setV] = useState('');
  return (
    <Modal opened onClose={onClose} title={t('gov.closeTopic')}>
      <Stack>
        <Textarea label={t('gov.outcome')} placeholder={t('gov.outcomeHint')} autosize minRows={3} value={v} onChange={(e) => setV(e.currentTarget.value)} />
        <Group justify="flex-end"><Button loading={pending} disabled={v.trim().length < 2} onClick={() => onSubmit(v.trim())}>{t('gov.closeTopic')}</Button></Group>
      </Stack>
    </Modal>
  );
}

// ---------------------------------------------------------------- council space in the residents' portal
interface Seat { propertyId: string; propertyName: string; role: 'chair' | 'member' }
interface CouncilView {
  property: { id: string; name: string }; seat: { memberId: string; role: 'chair' | 'member' }; today: string;
  members: { id: string; name: string; role: 'chair' | 'member'; ref: string; termEndsOn: string | null }[];
  accounts: {
    year: number; calledYtdCents: number; collectedYtdCents: number; collectionRate: number | null; balanceCents: number; overdueCents: number; accounts: number;
    arrears: { ref: string; overdueCents: number; over90Cents: number; oldestDue: string | null; balanceCents: number; formalDemand: boolean; paymentPlan: boolean }[];
    budget: { label: string; operatingCents: number; reserveCents: number; totalCents: number; calledCents: number; callsIssued: number; lines: { heading: string; amount_cents: number; key_code: string }[] } | null;
    calls: { number: number; title: string; due_date: string; total_cents: number }[];
    last30Days: { payments: number; amountCents: number };
  };
  cover: { mandate: Mandate | null; nextMandate: Mandate | null; policies: Policy[] };
  alerts: LegalAlert[];
  meetings: { id: string; number: number; title: string; kind: string; starts_at: string; status: string; location: string | null; items: { position: number; title: string; majority: string; status: string }[] }[];
  topics: TopicRow[];
}

export function useCouncilSeats() {
  return useQuery({ queryKey: ['council-seats'], queryFn: () => api.get<Seat[]>('/api/r/council'), staleTime: 60_000 });
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <Paper withBorder p="sm">
      <Text size="xs" c="dimmed">{label}</Text>
      <Text fw={700} c={color}>{value}</Text>
    </Paper>
  );
}

export function PortalCouncil() {
  const { t, i18n } = useTranslation();
  const seats = useCouncilSeats();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<string | null>(params.get('topic') ? 'topics' : 'overview');
  const [newTopic, setNewTopic] = useState(false);
  const pid = params.get('property') ?? seats.data?.[0]?.propertyId ?? null;
  const topic = params.get('topic');
  const setParam = (k: string, v: string | null) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };
  const q = useQuery({ queryKey: ['council', pid], queryFn: () => api.get<CouncilView>(`/api/r/council/${pid}`), enabled: !!pid });
  const docs = useQuery({
    queryKey: ['council-docs', pid], enabled: !!pid && tab === 'documents',
    queryFn: () => api.get<{ id: string; title: string; category: string; file_name: string; visibility: string; created_at: string }[]>(`/api/r/council/${pid}/documents`),
  });
  useEffect(() => { if (topic) setTab('topics'); }, [topic]);
  if (seats.isLoading) return <PageLoader />;
  if (!seats.data?.length) return <Navigate to="/r" replace />;
  if (q.isLoading || !q.data) return q.error ? <ErrorAlert error={q.error} /> : <PageLoader />;
  const v = q.data;
  const a = v.accounts;
  return (
    <Stack>
      {seats.data.length > 1 && (
        <Select label={t('council.choose')} value={pid} allowDeselect={false} onChange={(x) => setParam('property', x)}
          data={seats.data.map((s) => ({ value: s.propertyId, label: s.propertyName }))} />
      )}
      <Alert variant="light" color="grape">{t('council.you', { role: t(`gov.role.${v.seat.role}`).toLowerCase(), property: v.property.name })}</Alert>
      <Tabs value={tab} onChange={setTab}>
        <Tabs.List>
          <Tabs.Tab value="overview">{t('council.tabOverview')}</Tabs.Tab>
          <Tabs.Tab value="accounts">{t('council.tabAccounts')}</Tabs.Tab>
          <Tabs.Tab value="meetings">{t('council.tabMeetings')}</Tabs.Tab>
          <Tabs.Tab value="documents">{t('council.tabDocuments')}</Tabs.Tab>
          <Tabs.Tab value="topics">{t('council.tabTopics')}</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="overview" pt="md">
          <Stack>
            <SimpleGrid cols={{ base: 2, sm: 3 }}>
              <Stat label={t('council.calledYtd', { year: a.year })} value={formatRs(a.calledYtdCents)} />
              <Stat label={t('council.collectedYtd', { year: a.year })} value={formatRs(a.collectedYtdCents)} />
              <Stat label={t('council.rate')} value={a.collectionRate === null ? '—' : `${a.collectionRate} %`} />
              <Stat label={t('council.overdue')} value={formatRs(a.overdueCents)} color={a.overdueCents > 0 ? 'red' : undefined} />
              <Stat label={t('council.balance')} value={formatRs(a.balanceCents)} />
              <Stat label={t('council.arrears')} value={`${a.arrears.length} / ${a.accounts}`} />
            </SimpleGrid>
            <Text size="xs" c="dimmed">{t('council.last30', { n: a.last30Days.payments, amount: formatRs(a.last30Days.amountCents) })}</Text>
            <Card withBorder>
              <Text fw={600} size="sm" mb="xs">{t('council.alerts')}</Text>
              <AlertList alerts={v.alerts} />
            </Card>
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <Card withBorder>
                <Text fw={600} size="sm">{t('council.mandate')}</Text>
                <Text size="sm">{v.cover.mandate ? t('council.mandateUntil', { syndic: v.cover.mandate.syndic_name, date: day(v.cover.mandate.end_on) }) : t('council.noMandate')}</Text>
                {v.cover.nextMandate && <Text size="xs" c="dimmed">{t('council.nextMandate', { date: day(v.cover.nextMandate.start_on) })}</Text>}
                <Text fw={600} size="sm" mt="sm">{t('council.insurance')}</Text>
                {v.cover.policies.length === 0 ? <Text size="sm">{t('council.noInsurance')}</Text>
                  : v.cover.policies.map((p) => <Text key={p.id} size="sm">{t('council.insuranceLine', { cover: t(`gov.cover.${p.cover}`), insurer: p.insurer, date: day(p.end_on) })}</Text>)}
              </Card>
              <Card withBorder>
                <Text fw={600} size="sm">{t('council.members')}</Text>
                {v.members.map((m) => <Text key={m.id} size="sm">{m.name} <Text span size="xs" c="dimmed">({m.ref} · {t(`gov.role.${m.role}`)})</Text></Text>)}
              </Card>
            </SimpleGrid>
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="accounts" pt="md">
          <Stack>
            <Card withBorder>
              {a.budget ? (
                <>
                  <Text fw={600} size="sm">{t('council.budget', { label: a.budget.label })}</Text>
                  <SimpleGrid cols={{ base: 1, sm: 3 }} my="xs">
                    <Stat label={t('council.budgetTotal')} value={formatRs(a.budget.totalCents)} />
                    <Stat label={t('council.reserve')} value={formatRs(a.budget.reserveCents)} />
                    <Stat label={t('council.budgetCalled', { n: a.budget.callsIssued })} value={formatRs(a.budget.calledCents)} />
                  </SimpleGrid>
                  <Table>
                    <Table.Thead><Table.Tr><Table.Th>{t('council.heading')}</Table.Th><Table.Th>{t('council.key')}</Table.Th><Table.Th ta="right">{t('council.amount')}</Table.Th></Table.Tr></Table.Thead>
                    <Table.Tbody>{a.budget.lines.map((l, i) => <Table.Tr key={i}><Table.Td>{l.heading}</Table.Td><Table.Td>{l.key_code}</Table.Td><Table.Td ta="right">{formatRs(l.amount_cents)}</Table.Td></Table.Tr>)}</Table.Tbody>
                  </Table>
                </>
              ) : <Text size="sm" c="dimmed">{t('council.noBudget')}</Text>}
            </Card>
            <Card withBorder>
              <Text fw={600} size="sm">{t('council.arrears')}</Text>
              <Text size="xs" c="dimmed" mb="xs">{t('council.arrearsHelp')}</Text>
              {a.arrears.length === 0 ? <Text size="sm" c="teal">{t('council.noArrears')}</Text> : (
                <Table.ScrollContainer minWidth={520}>
                  <Table>
                    <Table.Thead><Table.Tr><Table.Th>{t('council.unit')}</Table.Th><Table.Th ta="right">{t('council.overdue')}</Table.Th><Table.Th ta="right">{t('council.over90')}</Table.Th><Table.Th>{t('council.oldest')}</Table.Th><Table.Th>{t('council.procedure')}</Table.Th></Table.Tr></Table.Thead>
                    <Table.Tbody>
                      {a.arrears.map((r) => (
                        <Table.Tr key={r.ref}>
                          <Table.Td>{r.ref}</Table.Td><Table.Td ta="right">{formatRs(r.overdueCents)}</Table.Td><Table.Td ta="right">{r.over90Cents ? formatRs(r.over90Cents) : '—'}</Table.Td>
                          <Table.Td>{day(r.oldestDue)}</Table.Td>
                          <Table.Td>{r.formalDemand && <Badge size="xs" color="red" variant="light" mr={4}>{t('council.demand')}</Badge>}{r.paymentPlan && <Badge size="xs" color="blue" variant="light">{t('council.plan')}</Badge>}</Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              )}
            </Card>
            <Card withBorder>
              <Text fw={600} size="sm" mb="xs">{t('council.calls')}</Text>
              <Table>
                <Table.Tbody>{a.calls.map((c) => <Table.Tr key={c.number}><Table.Td>{c.number}</Table.Td><Table.Td>{c.title}</Table.Td><Table.Td>{t('council.due')} {day(c.due_date)}</Table.Td><Table.Td ta="right">{formatRs(c.total_cents)}</Table.Td></Table.Tr>)}</Table.Tbody>
              </Table>
            </Card>
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="meetings" pt="md">
          <Stack>
            {v.meetings.length === 0 && <Text size="sm" c="dimmed">{t('council.noMeetings')}</Text>}
            {v.meetings.map((m) => (
              <Card withBorder key={m.id}>
                <Group justify="space-between">
                  <Text fw={600}>{t('gov.meetingN', { n: m.number })} — {m.title}</Text>
                  <Badge variant="light">{t(`meetings.status.${m.status}`)}</Badge>
                </Group>
                <Text size="sm" c="dimmed">{when(m.starts_at, i18n.language)}{m.location ? ` · ${m.location}` : ''}</Text>
                <Text size="sm" fw={500} mt="xs">{t('council.agenda')}</Text>
                {m.items.map((i) => <Text key={i.position} size="sm">{i.position}. {i.title} <Text span size="xs" c="dimmed">({t(`meetings.majority.${i.majority}`)}{m.status === 'closed' ? ` · ${t(`meetings.istatus.${i.status}`)}` : ''})</Text></Text>)}
              </Card>
            ))}
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="documents" pt="md">
          <Card withBorder>
            <Text fw={600} size="sm" mb="xs">{t('council.documents')}</Text>
            {docs.isLoading ? <PageLoader /> : (docs.data ?? []).length === 0 ? <Text size="sm" c="dimmed">{t('common.none')}</Text> : (
              <Stack gap={6}>
                {(docs.data ?? []).map((d) => (
                  <Group key={d.id} justify="space-between">
                    <div>
                      <Anchor href={`/api/r/council/${pid}/documents/${d.id}/download`} size="sm">{d.title}</Anchor>
                      <Text size="xs" c="dimmed">{t(`documents.categories.${d.category}`)} · {formatDate(d.created_at)}</Text>
                    </div>
                    {d.visibility === 'council' && <Badge size="xs" color="grape" variant="light">{t('council.councilOnly')}</Badge>}
                  </Group>
                ))}
              </Stack>
            )}
          </Card>
        </Tabs.Panel>

        <Tabs.Panel value="topics" pt="md">
          <Stack>
            <Group justify="flex-end"><Button size="xs" onClick={() => setNewTopic(true)}>{t('council.newTopic')}</Button></Group>
            <TopicTable topics={v.topics} onOpen={(id) => setParam('topic', id)} />
          </Stack>
        </Tabs.Panel>
      </Tabs>
      {newTopic && pid && <CouncilNewTopic propertyId={pid} onClose={() => setNewTopic(false)} onDone={(id) => setParam('topic', id)} />}
      <Modal opened={!!topic} onClose={() => setParam('topic', null)} size="lg" title={v.property.name}>
        {topic && pid && <CouncilTopic propertyId={pid} topicId={topic} />}
      </Modal>
    </Stack>
  );
}

function CouncilNewTopic({ propertyId, onClose, onDone }: { propertyId: string; onClose: () => void; onDone: (id: string) => void }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const qc = useQueryClient();
  const [f, setF] = useState({ title: '', body: '' });
  const save = useMutation({
    mutationFn: () => api.post<{ id: string }>(`/api/r/council/${propertyId}/topics`, f),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['council', propertyId] }); onDone(r.id); onClose(); }, onError: notify.error,
  });
  return (
    <Modal opened onClose={onClose} title={t('council.newTopic')}>
      <Stack>
        <TextInput label={t('gov.topicTitle')} value={f.title} onChange={(e) => setF({ ...f, title: e.currentTarget.value })} />
        <Textarea label={t('gov.body')} autosize minRows={4} value={f.body} onChange={(e) => setF({ ...f, body: e.currentTarget.value })} />
        <Group justify="flex-end"><Button loading={save.isPending} disabled={f.title.trim().length < 3 || f.body.trim().length < 3} onClick={() => save.mutate()}>{t('gov.send')}</Button></Group>
      </Stack>
    </Modal>
  );
}

function CouncilTopic({ propertyId, topicId }: { propertyId: string; topicId: string }) {
  const { t } = useTranslation();
  const notify = useNotify();
  const qc = useQueryClient();
  const url = `/api/r/council/${propertyId}/topics/${topicId}`;
  const q = useQuery({ queryKey: ['council-topic', topicId], queryFn: () => api.get<TopicDetail>(url) });
  const mine = q.data?.opinions.find((o) => o.memberId === q.data?.memberId);
  const [opinion, setOpinion] = useState<Opinion | null>(null);
  const [comment, setComment] = useState('');
  useEffect(() => { if (mine) { setOpinion(mine.opinion); setComment(mine.comment ?? ''); } }, [mine?.opinion, mine?.comment]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['council-topic', topicId] }); void qc.invalidateQueries({ queryKey: ['council', propertyId] }); };
  const reply = useMutation({ mutationFn: ({ body }: { body: string; reset: () => void }) => api.post(`${url}/comments`, { body }), onSuccess: (_r, v) => { v.reset(); refresh(); }, onError: notify.error });
  const give = useMutation({ mutationFn: () => api.put(`${url}/opinion`, { opinion, comment: comment || null }), onSuccess: () => { notify.ok(t('council.opinionSaved')); refresh(); }, onError: notify.error });
  if (q.isLoading) return <PageLoader />;
  if (!q.data) return <ErrorAlert error={q.error} />;
  const open = q.data.topic.status === 'open';
  return (
    <Stack>
      <Thread d={q.data} docUrl={(id) => `/api/r/council/${propertyId}/documents/${id}/download`} />
      {open && q.data.topic.kind === 'opinion' && (
        <Card withBorder>
          <Text fw={600} size="sm" mb="xs">{t('council.yourOpinion')}</Text>
          <SegmentedControl fullWidth value={opinion ?? ''} onChange={(x) => setOpinion(x as Opinion)}
            data={(['favourable', 'unfavourable', 'abstain'] as Opinion[]).map((o) => ({ value: o, label: t(`gov.opinion.${o}`) }))} />
          <Textarea mt="xs" label={t('council.comment')} autosize minRows={2} value={comment} onChange={(e) => setComment(e.currentTarget.value)} />
          <Group justify="flex-end" mt="xs"><Button size="xs" disabled={!opinion} loading={give.isPending} onClick={() => give.mutate()}>{t('council.giveOpinion')}</Button></Group>
        </Card>
      )}
      {open && <ReplyBox pending={reply.isPending} onSend={(body, reset) => reply.mutate({ body, reset })} />}
    </Stack>
  );
}

import {
  Alert, Anchor, AppShell, Badge, Button, Card, Center, Checkbox, FileButton, Group, Menu, Modal, NumberInput, Paper, PasswordInput, SegmentedControl, Select,
  Stack, Tabs, Text, Textarea, TextInput, Title, UnstyledButton,
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError, formatDate, formatRs, type Me } from '../api';
import { setLanguage } from '../i18n';
import { ErrorAlert, PageLoader, useNotify } from '../ui';
import { NewIncidentModal, PAY_METHODS, STATUS_COLOR, Timeline, type IncidentUpdate } from './operations';
import { formatSize, readBase64 } from './property-people';
import { PortalRecovery } from './recovery';
import { PortalMeetings } from './meetings';
import { PortalCouncil, useCouncilSeats } from './governance';

// ------------------------------------------------------------------ public self-registration page
interface Invitation { fullName: string; email: string; managerName: string; propertyName: string; unitRef: string; language: 'en' | 'fr'; existingAccount: boolean }

export function RegisterPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const qc = useQueryClient();
  const inv = useQuery({ queryKey: ['invitation', token], queryFn: () => api.get<Invitation>(`/api/public/invitations/${token}`), enabled: !!token });
  const form = useForm({ initialValues: { fullName: '', phone: '', password: '', confirm: '', acceptTerms: false } });
  const [lang, setLang] = useState<'en' | 'fr'>('en');

  useEffect(() => {
    if (inv.data) {
      form.setFieldValue('fullName', inv.data.fullName);
      setLang(inv.data.language);
      setLanguage(inv.data.language);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inv.data]);

  const accept = useMutation({
    mutationFn: (v: typeof form.values) => api.post(`/api/public/invitations/${token}/accept`, {
      fullName: v.fullName, phone: v.phone || null, password: v.password, language: lang, acceptTerms: v.acceptTerms,
    }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['me'] }); window.location.href = '/r'; },
  });

  const invalid = !token || (inv.error instanceof ApiError);
  return (
    <Center mih="100vh" bg="gray.0" p="md">
      <Paper withBorder shadow="sm" p="xl" w={460} maw="100%">
        <Stack>
          <Group justify="space-between">
            <div>
              <Title order={2} c="teal.8">{t('app.name')}</Title>
              <Text size="sm" c="dimmed">{t('app.tagline')}</Text>
            </div>
            <SegmentedControl size="xs" value={lang} onChange={(v) => { setLang(v as 'en' | 'fr'); setLanguage(v as 'en' | 'fr'); }}
              data={[{ value: 'en', label: 'EN' }, { value: 'fr', label: 'FR' }]} />
          </Group>
          {inv.isLoading && <PageLoader />}
          {invalid && (
            <Alert color="orange" title={t('register.invalidTitle')}>
              {inv.error instanceof ApiError && inv.error.code === 'invitation_expired' ? t('register.expired') : t('register.invalid')}
            </Alert>
          )}
          {inv.data && (
            <form onSubmit={form.onSubmit((v) => accept.mutate(v))}>
              <Stack>
                <Title order={4}>{t('register.title')}</Title>
                <Text size="sm">{t('register.intro', { manager: inv.data.managerName, property: inv.data.propertyName, unit: inv.data.unitRef })}</Text>
                <TextInput label={t('common.email')} value={inv.data.email} disabled />
                <ErrorAlert error={accept.error} />
                <TextInput label={t('residents.fullName')} required {...form.getInputProps('fullName')} />
                {inv.data.existingAccount ? (
                  <>
                    <Alert variant="light">{t('register.existing')}</Alert>
                    <PasswordInput label={t('auth.password')} required autoComplete="current-password" {...form.getInputProps('password')} />
                  </>
                ) : (
                  <>
                    <TextInput label={t('register.phone')} {...form.getInputProps('phone')} />
                    <PasswordInput label={t('auth.newPassword')} description={t('auth.passwordRule')} required autoComplete="new-password" {...form.getInputProps('password')} />
                    <PasswordInput label={t('auth.confirmPassword')} required autoComplete="new-password" {...form.getInputProps('confirm')}
                      error={form.values.confirm && form.values.confirm !== form.values.password ? t('auth.passwordsDiffer') : undefined} />
                  </>
                )}
                <Checkbox label={t('register.terms')} {...form.getInputProps('acceptTerms', { type: 'checkbox' })} />
                <Button type="submit" loading={accept.isPending}
                  disabled={!form.values.acceptTerms || (!inv.data.existingAccount && form.values.password !== form.values.confirm)}>
                  {t('register.submit')}
                </Button>
              </Stack>
            </form>
          )}
        </Stack>
      </Paper>
    </Center>
  );
}

// ------------------------------------------------------------------ residents' portal
interface Home {
  units: { unit_id: string; ref: string; unit_type: string; floor: string | null; building_name: string | null; property_id: string; property_name: string; property_address: string | null; relation: string }[];
  announcements: { id: string; title: string; body: string; published_at: string }[];
  documents: { id: string; title: string; category: string; created_at: string }[];
  manager: { name: string; email: string | null; phone: string | null };
}

export function ResidentApp({ me }: { me: Me }) {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const tab = location.pathname.split('/')[2] ?? 'home';
  const seats = useCouncilSeats();

  async function signOut() {
    await api.post('/api/auth/logout');
    qc.clear();
    window.location.href = '/login';
  }
  async function changeLang(lang: string) {
    setLanguage(lang as 'en' | 'fr');
    await api.patch('/api/r/profile', { language: lang }).catch(() => undefined);
  }

  return (
    <AppShell header={{ height: 56 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Title order={3} c="teal.8">{t('app.name')}</Title>
          <Group gap="xs" wrap="nowrap">
            <SegmentedControl size="xs" value={i18n.language.startsWith('fr') ? 'fr' : 'en'} onChange={changeLang}
              data={[{ value: 'en', label: 'EN' }, { value: 'fr', label: 'FR' }]} />
            <Menu position="bottom-end">
              <Menu.Target><UnstyledButton><Text size="sm" fw={500}>{me.user.fullName.split(' ')[0]}</Text></UnstyledButton></Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>{me.user.email}</Menu.Label>
                <Menu.Item onClick={() => navigate('/account/password')}>{t('common.changePassword')}</Menu.Item>
                <Menu.Item color="red" onClick={signOut}>{t('common.signOut')}</Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Main>
        <Stack maw={720} mx="auto">
          <Tabs value={tab} onChange={(v) => navigate(v === 'home' ? '/r' : `/r/${v}`)}>
            <Tabs.List grow>
              <Tabs.Tab value="home">{t('portal.home')}</Tabs.Tab>
              <Tabs.Tab value="account">{t('portal.account')}</Tabs.Tab>
              <Tabs.Tab value="meetings">{t('portal.meetings')}</Tabs.Tab>
              {(seats.data?.length ?? 0) > 0 && <Tabs.Tab value="council">{t('portal.council')}</Tabs.Tab>}
              <Tabs.Tab value="incidents">{t('portal.incidents')}</Tabs.Tab>
              <Tabs.Tab value="documents">{t('portal.documents')}</Tabs.Tab>
              <Tabs.Tab value="news">{t('portal.news')}</Tabs.Tab>
              <Tabs.Tab value="profile">{t('portal.profile')}</Tabs.Tab>
            </Tabs.List>
          </Tabs>
          <Routes>
            <Route index element={<PortalHome me={me} />} />
            <Route path="account" element={<PortalAccount />} />
            <Route path="meetings" element={<PortalMeetings />} />
            <Route path="council" element={<PortalCouncil />} />
            <Route path="incidents" element={<PortalIncidents />} />
            <Route path="documents" element={<PortalDocuments />} />
            <Route path="news" element={<PortalNews />} />
            <Route path="profile" element={<PortalProfile />} />
            <Route path="*" element={<Navigate to="/r" replace />} />
          </Routes>
        </Stack>
      </AppShell.Main>
    </AppShell>
  );
}

function useHome() {
  return useQuery({ queryKey: ['r-home'], queryFn: () => api.get<Home>('/api/r/home') });
}

function PortalHome({ me }: { me: Me }) {
  const { t } = useTranslation();
  const q = useHome();
  if (q.isLoading) return <PageLoader />;
  if (!q.data) return <ErrorAlert error={q.error} />;
  const { units, announcements, documents, manager } = q.data;
  return (
    <Stack>
      <Title order={3}>{t('portal.hello', { name: me.user.fullName.split(' ')[0] })}</Title>
      {units.map((u) => (
        <Card key={u.unit_id} withBorder>
          <Text fw={600}>{u.property_name}</Text>
          <Text size="sm">{t('property.unit')} {u.ref}{u.building_name ? ` · ${u.building_name}` : ''}{u.floor ? ` · ${t('property.floor')} ${u.floor}` : ''}</Text>
          {u.property_address && <Text size="xs" c="dimmed">{u.property_address}</Text>}
        </Card>
      ))}
      <Alert variant="light" color="teal">{t('portal.accountSoon')}</Alert>
      <Card withBorder>
        <Text fw={600} mb="xs">{t('portal.latestNews')}</Text>
        {announcements.length === 0 && <Text size="sm" c="dimmed">{t('common.none')}</Text>}
        {announcements.map((n) => (
          <Stack key={n.id} gap={2} mb="sm">
            <Text size="sm" fw={500}>{n.title}</Text>
            <Text size="xs" c="dimmed">{formatDate(n.published_at)}</Text>
            <Text size="sm" lineClamp={3} style={{ whiteSpace: 'pre-wrap' }}>{n.body}</Text>
          </Stack>
        ))}
      </Card>
      <Card withBorder>
        <Text fw={600} mb="xs">{t('portal.latestDocuments')}</Text>
        {documents.length === 0 && <Text size="sm" c="dimmed">{t('common.none')}</Text>}
        {documents.map((d) => (
          <Group key={d.id} justify="space-between" mb={4}>
            <Anchor size="sm" href={`/api/r/documents/${d.id}/download`}>{d.title}</Anchor>
            <Text size="xs" c="dimmed">{formatDate(d.created_at).slice(0, 10)}</Text>
          </Group>
        ))}
      </Card>
      <Card withBorder>
        <Text fw={600} mb="xs">{t('portal.contact')}</Text>
        <Text size="sm">{manager.name}</Text>
        {manager.phone && <Anchor size="sm" href={`tel:${manager.phone}`}>{manager.phone}</Anchor>}
        {manager.email && <Anchor size="sm" display="block" href={`mailto:${manager.email}`}>{manager.email}</Anchor>}
      </Card>
    </Stack>
  );
}

interface AccountData {
  unitId: string; ref: string; propertyName: string; balanceCents: number;
  entries: { id: string; entry_date: string; kind: string; component: string | null; description: string; amount_cents: number; balance_cents: number; payment_reference: string | null; notice_id: string | null }[];
  notices: { id: string; amount_cents: number; payment_reference: string; title: string; due_date: string; number: number }[];
  payTo: { bank_name: string | null; bank_account_name: string | null; bank_account_number: string | null; juice_number: string | null };
}

interface MyPayments {
  declarations: { id: string; unit_id: string; amount_cents: number; paid_on: string; method: string; reference: string | null; status: string; reject_reason: string | null; created_at: string }[];
  receipts: { id: string; unit_id: string; receipt_number: number; amount_cents: number; paid_on: string; method: string; status: string }[];
}

function DeclarePaymentModal({ unitId, balance, reference, onClose }: { unitId: string; balance: number; reference: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const [amountRs, setAmount] = useState<number | string>(balance > 0 ? balance / 100 : '');
  const [paidOn, setPaidOn] = useState(new Date().toISOString().slice(0, 10));
  const [method, setMethod] = useState('bank_transfer');
  const [ref, setRef] = useState(reference ?? '');
  const [note, setNote] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const send = useMutation({
    mutationFn: async () => api.post('/api/r/payments', {
      unitId, amountCents: Math.round(Number(amountRs) * 100), paidOn, method, reference: ref || null, note: note || null,
      ...(proof ? { proof: { fileName: proof.name, fileBase64: await readBase64(proof) } } : {}),
    }),
    onSuccess: () => { notify.ok(t('portal.declared')); void qc.invalidateQueries({ queryKey: ['r-payments'] }); onClose(); },
  });
  return (
    <Modal opened onClose={onClose} title={t('portal.iHavePaid')}>
      <Stack>
        <Text size="sm">{t('portal.declareText')}</Text>
        <ErrorAlert error={send.error} />
        <NumberInput label={t('payments.amountRs')} required min={0.01} decimalScale={2} thousandSeparator="," value={amountRs} onChange={setAmount} />
        <TextInput type="date" label={t('payments.paidOn')} required value={paidOn} onChange={(e) => setPaidOn(e.currentTarget.value)} />
        <Select label={t('payments.method')} allowDeselect={false} value={method} onChange={(v) => setMethod(v ?? 'bank_transfer')}
          data={PAY_METHODS.map((m) => ({ value: m, label: t(`payments.methods.${m}`) }))} />
        <TextInput label={t('payments.bankReference')} value={ref} onChange={(e) => setRef(e.currentTarget.value)} />
        <Textarea label={t('portal.note')} autosize value={note} onChange={(e) => setNote(e.currentTarget.value)} />
        <Group>
          <FileButton onChange={setProof} accept="image/jpeg,image/png,image/webp,application/pdf">{(props) => <Button {...props} variant="light" size="xs">{t('portal.addProof')}</Button>}</FileButton>
          {proof && <Text size="xs">{proof.name}</Text>}
        </Group>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>{t('common.cancel')}</Button>
          <Button disabled={!(Number(amountRs) > 0)} loading={send.isPending} onClick={() => send.mutate()}>{t('portal.send')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function PortalAccount() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['r-account'], queryFn: () => api.get<AccountData[]>('/api/r/account') });
  const pays = useQuery({ queryKey: ['r-payments'], queryFn: () => api.get<MyPayments>('/api/r/payments') });
  const [declaring, setDeclaring] = useState<{ unitId: string; balance: number; reference: string | null } | null>(null);
  if (q.isLoading) return <PageLoader />;
  return (
    <Stack>
      <ErrorAlert error={q.error} />
      {declaring && <DeclarePaymentModal {...declaring} onClose={() => setDeclaring(null)} />}
      <PortalRecovery />
      {(q.data ?? []).map((a) => {
        const latest = a.notices[0];
        return (
          <Stack key={a.unitId}>
            <Card withBorder>
              <Text size="sm" c="dimmed">{a.propertyName} · {t('property.unit')} {a.ref}</Text>
              <Text size="xs" tt="uppercase" c="dimmed" mt="xs">{t('portal.balance')}</Text>
              <Text size="xl" fw={700} c={a.balanceCents > 0 ? 'orange.8' : 'teal.8'}>{formatRs(a.balanceCents)}</Text>
              <Text size="xs" c="dimmed">{a.balanceCents > 0 ? t('portal.toPay') : a.balanceCents < 0 ? t('portal.inCredit') : t('portal.upToDate')}</Text>
            </Card>
            {latest && a.balanceCents > 0 && (
              <Card withBorder style={{ borderColor: 'var(--mantine-color-teal-6)' }}>
                <Text fw={600} mb={4}>{t('portal.howToPay')}</Text>
                <Text size="sm">{t('portal.quoteReference')}</Text>
                <Text size="lg" fw={700} ff="monospace">{latest.payment_reference}</Text>
                {a.payTo.bank_account_number && <Text size="sm" mt={4}>{t('portal.bankTransfer')}: {[a.payTo.bank_name, a.payTo.bank_account_name, a.payTo.bank_account_number].filter(Boolean).join(' · ')}</Text>}
                {a.payTo.juice_number && <Text size="sm">Juice: {a.payTo.juice_number}</Text>}
                <Button mt="sm" onClick={() => setDeclaring({ unitId: a.unitId, balance: a.balanceCents, reference: latest.payment_reference })}>{t('portal.iHavePaid')}</Button>
                <Text size="xs" c="dimmed" mt={4}>{t('portal.iHavePaidHelp')}</Text>
              </Card>
            )}
            {(() => {
              const decls = (pays.data?.declarations ?? []).filter((d) => d.unit_id === a.unitId && d.status !== 'confirmed');
              const recs = (pays.data?.receipts ?? []).filter((r) => r.unit_id === a.unitId);
              if (!decls.length && !recs.length) return null;
              return (
                <Card withBorder>
                  <Text fw={600} mb="xs">{t('portal.myPayments')}</Text>
                  {decls.map((d) => (
                    <Group key={d.id} justify="space-between" mb={6} wrap="nowrap">
                      <div>
                        <Text size="sm">{formatRs(d.amount_cents)} · {formatDate(d.paid_on).slice(0, 10)}</Text>
                        {d.reject_reason && <Text size="xs" c="red">{d.reject_reason}</Text>}
                      </div>
                      <Badge color={d.status === 'pending' ? 'blue' : 'red'} variant="light">{t(`payments.status.${d.status}`)}</Badge>
                    </Group>
                  ))}
                  {recs.map((r) => (
                    <Group key={r.id} justify="space-between" mb={6} wrap="nowrap">
                      <Text size="sm">{t('portal.receipt', { n: r.receipt_number })} · {formatRs(r.amount_cents)} · {formatDate(r.paid_on).slice(0, 10)}</Text>
                      <Group gap="xs" wrap="nowrap">
                        {r.status === 'reversed' && <Badge color="red" variant="light">{t('payments.status.reversed')}</Badge>}
                        <Anchor size="sm" href={`/api/r/receipts/${r.id}/pdf`} target="_blank">PDF</Anchor>
                      </Group>
                    </Group>
                  ))}
                </Card>
              );
            })()}
            <Card withBorder>
              <Text fw={600} mb="xs">{t('portal.notices')}</Text>
              {a.notices.length === 0 && <Text size="sm" c="dimmed">{t('common.none')}</Text>}
              {a.notices.map((n) => (
                <Group key={n.id} justify="space-between" mb={6} wrap="nowrap">
                  <div>
                    <Text size="sm" fw={500}>{n.title}</Text>
                    <Text size="xs" c="dimmed">{t('finance.dueDate')} {formatDate(n.due_date).slice(0, 10)} · {n.payment_reference}</Text>
                  </div>
                  <Group gap="xs" wrap="nowrap">
                    <Text size="sm" fw={500}>{formatRs(n.amount_cents)}</Text>
                    <Anchor size="sm" href={`/api/r/notices/${n.id}/pdf`} target="_blank">PDF</Anchor>
                  </Group>
                </Group>
              ))}
            </Card>
            <Card withBorder>
              <Text fw={600} mb="xs">{t('accounts.statement')}</Text>
              {a.entries.length === 0 && <Text size="sm" c="dimmed">{t('accounts.noEntries')}</Text>}
              {a.entries.map((e) => (
                <Group key={e.id} justify="space-between" mb={6} wrap="nowrap" align="flex-start">
                  <div>
                    <Text size="sm">{e.description}</Text>
                    <Text size="xs" c="dimmed">{formatDate(e.entry_date).slice(0, 10)}</Text>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <Text size="sm" c={e.amount_cents < 0 ? 'teal' : undefined}>{e.amount_cents < 0 ? '−' : ''}{formatRs(Math.abs(e.amount_cents))}</Text>
                    <Text size="xs" c="dimmed">{t('accounts.balance')} {formatRs(e.balance_cents)}</Text>
                  </div>
                </Group>
              ))}
            </Card>
          </Stack>
        );
      })}
    </Stack>
  );
}

interface MyIncident { id: string; number: number; title: string; status: string; category: string; urgency: string; created_at: string; updated_at: string; property_name: string; unit_ref: string | null }

function PortalIncidents() {
  const { t } = useTranslation();
  const home = useHome();
  const q = useQuery({ queryKey: ['r-incidents'], queryFn: () => api.get<MyIncident[]>('/api/r/incidents') });
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const units = (home.data?.units ?? []).map((u) => ({ value: u.unit_id, label: `${u.property_name} · ${u.ref}` }));
  if (open) return <PortalIncidentDetail id={open} onBack={() => setOpen(null)} />;
  return (
    <Stack>
      <Button onClick={() => setCreating(true)} disabled={!units.length}>{t('incidents.new')}</Button>
      {q.isLoading && <PageLoader />}
      {(q.data ?? []).length === 0 && !q.isLoading && <Text c="dimmed" size="sm">{t('portal.noIncidents')}</Text>}
      {(q.data ?? []).map((i) => (
        <Card key={i.id} withBorder padding="sm" style={{ cursor: 'pointer' }} onClick={() => setOpen(i.id)}>
          <Group justify="space-between" wrap="nowrap">
            <div>
              <Text fw={500} size="sm">#{i.number} · {i.title}</Text>
              <Text size="xs" c="dimmed">{formatDate(i.created_at)} · {t(`incidents.categories.${i.category}`)}</Text>
            </div>
            <Badge color={STATUS_COLOR[i.status]} variant="light">{t(`incidents.statuses.${i.status}`)}</Badge>
          </Group>
        </Card>
      ))}
      {creating && <NewIncidentModal url="/api/r/incidents" units={units} onClose={() => setCreating(false)} />}
    </Stack>
  );
}

function PortalIncidentDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['r-incident', id], queryFn: () => api.get<{ incident: MyIncident & { description: string; location: string | null }; updates: IncidentUpdate[] }>(`/api/r/incidents/${id}`) });
  const [message, setMessage] = useState('');
  const send = useMutation({
    mutationFn: () => api.post(`/api/r/incidents/${id}/comments`, { message }),
    onSuccess: () => { setMessage(''); void qc.invalidateQueries({ queryKey: ['r-incident', id] }); },
  });
  if (!q.data) return <PageLoader />;
  const i = q.data.incident;
  return (
    <Stack>
      <Anchor size="sm" component="button" onClick={onBack}>← {t('common.back')}</Anchor>
      <Card withBorder>
        <Group justify="space-between"><Text fw={600}>#{i.number} · {i.title}</Text><Badge color={STATUS_COLOR[i.status]} variant="light">{t(`incidents.statuses.${i.status}`)}</Badge></Group>
        <Text size="sm" mt="xs" style={{ whiteSpace: 'pre-wrap' }}>{i.description}</Text>
        <Text size="xs" c="dimmed" mt={4}>{formatDate(i.created_at)}{i.location ? ` · ${i.location}` : ''}</Text>
      </Card>
      <Timeline updates={q.data.updates} photoUrl={(aid) => `/api/r/incidents/${id}/attachments/${aid}`} />
      {i.status !== 'closed' && (
        <Card withBorder>
          <ErrorAlert error={send.error} />
          <Textarea label={t('portal.addMessage')} autosize minRows={2} value={message} onChange={(e) => setMessage(e.currentTarget.value)} />
          <Group justify="flex-end" mt="xs"><Button size="xs" disabled={!message.trim()} loading={send.isPending} onClick={() => send.mutate()}>{t('portal.send')}</Button></Group>
        </Card>
      )}
    </Stack>
  );
}

function PortalDocuments() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['r-docs'], queryFn: () => api.get<{ id: string; title: string; category: string; file_name: string; size_bytes: number; created_at: string; property_name: string }[]>('/api/r/documents') });
  if (q.isLoading) return <PageLoader />;
  return (
    <Stack>
      <ErrorAlert error={q.error} />
      {(q.data ?? []).length === 0 && <Text c="dimmed">{t('common.none')}</Text>}
      {(q.data ?? []).map((d) => (
        <Card key={d.id} withBorder padding="sm">
          <Anchor fw={500} href={`/api/r/documents/${d.id}/download`}>{d.title}</Anchor>
          <Text size="xs" c="dimmed">{t(`documents.categories.${d.category}`)} · {d.property_name} · {formatDate(d.created_at).slice(0, 10)} · {formatSize(d.size_bytes)}</Text>
        </Card>
      ))}
    </Stack>
  );
}

function PortalNews() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['r-news'], queryFn: () => api.get<{ id: string; title: string; body: string; published_at: string; property_name: string }[]>('/api/r/announcements') });
  if (q.isLoading) return <PageLoader />;
  return (
    <Stack>
      <ErrorAlert error={q.error} />
      {(q.data ?? []).length === 0 && <Text c="dimmed">{t('common.none')}</Text>}
      {(q.data ?? []).map((n) => (
        <Card key={n.id} withBorder>
          <Text fw={600}>{n.title}</Text>
          <Text size="xs" c="dimmed">{formatDate(n.published_at)} · {n.property_name}</Text>
          <Text size="sm" mt="xs" style={{ whiteSpace: 'pre-wrap' }}>{n.body}</Text>
        </Card>
      ))}
    </Stack>
  );
}

function PortalProfile() {
  const { t } = useTranslation();
  const notify = useNotify();
  const q = useQuery({ queryKey: ['r-profile'], queryFn: () => api.get<{ full_name: string; email: string | null; phone: string | null; language: 'en' | 'fr'; country: string | null; postal_address: string | null }>('/api/r/profile') });
  const form = useForm({ initialValues: { phone: '', country: '', postalAddress: '' } });
  useEffect(() => {
    if (q.data) form.setValues({ phone: q.data.phone ?? '', country: q.data.country ?? '', postalAddress: q.data.postal_address ?? '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data]);
  const save = useMutation({ mutationFn: (v: typeof form.values) => api.patch('/api/r/profile', v), onSuccess: () => notify.ok(t('common.saved')), onError: notify.error });
  if (q.isLoading) return <PageLoader />;
  return (
    <Card withBorder>
      <form onSubmit={form.onSubmit((v) => save.mutate(v))}>
        <Stack>
          <TextInput label={t('residents.fullName')} value={q.data?.full_name ?? ''} disabled />
          <TextInput label={t('common.email')} value={q.data?.email ?? ''} disabled description={t('portal.emailHelp')} />
          <TextInput label={t('common.phone')} {...form.getInputProps('phone')} />
          <TextInput label={t('residents.country')} {...form.getInputProps('country')} />
          <TextInput label={t('residents.postalAddress')} {...form.getInputProps('postalAddress')} />
          <Group justify="flex-end"><Button type="submit" loading={save.isPending}>{t('common.save')}</Button></Group>
        </Stack>
      </form>
    </Card>
  );
}

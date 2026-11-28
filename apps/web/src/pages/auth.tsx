import { Anchor, Button, Center, Code, Image, Paper, PasswordInput, PinInput, Stack, Text, TextInput, Title } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { api } from '../api';
import { ErrorAlert, PageLoader, useNotify } from '../ui';

function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <Center mih="100vh" bg="gray.0" p="md">
      <Paper withBorder shadow="sm" p="xl" w={420} maw="100%">
        <Stack>
          <div>
            <Title order={2} c="teal.8">{t('app.name')}</Title>
            <Text size="sm" c="dimmed">{t('app.tagline')}</Text>
          </div>
          <Title order={4}>{title}</Title>
          {children}
        </Stack>
      </Paper>
    </Center>
  );
}

export function LoginPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/auth/login', { email, password });
      await qc.invalidateQueries({ queryKey: ['me'] });
      navigate('/');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard title={t('auth.signIn')}>
      <form onSubmit={submit}>
        <Stack>
          <ErrorAlert error={error} />
          <TextInput label={t('common.email')} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.currentTarget.value)} />
          <PasswordInput label={t('auth.password')} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.currentTarget.value)} />
          <Button type="submit" loading={busy}>{t('auth.signIn')}</Button>
        </Stack>
      </form>
    </AuthCard>
  );
}

export function MfaPage({ stage }: { stage: 'mfa_setup' | 'mfa_verify' }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const setup = useQuery({
    queryKey: ['mfa-setup'],
    queryFn: () => api.post<{ secret: string; qrDataUrl: string }>('/api/auth/mfa/setup'),
    enabled: stage === 'mfa_setup',
    staleTime: Infinity,
  });

  async function submit(value = code) {
    if (value.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(stage === 'mfa_setup' ? '/api/auth/mfa/enable' : '/api/auth/mfa/verify', { code: value });
      await qc.invalidateQueries({ queryKey: ['me'] });
    } catch (err) {
      setError(err);
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await api.post('/api/auth/logout');
    window.location.href = '/login';
  }

  return (
    <AuthCard title={stage === 'mfa_setup' ? t('auth.mfaSetupTitle') : t('auth.mfaVerifyTitle')}>
      <Text size="sm">{stage === 'mfa_setup' ? t('auth.mfaSetupText') : t('auth.mfaVerifyText')}</Text>
      {stage === 'mfa_setup' && (setup.isLoading ? <PageLoader /> : setup.data && (
        <Stack align="center" gap="xs">
          <Image src={setup.data.qrDataUrl} w={200} h={200} alt="QR code" />
          <Text size="xs" c="dimmed">{t('auth.mfaManual')}</Text>
          <Code>{setup.data.secret}</Code>
        </Stack>
      ))}
      <ErrorAlert error={error} />
      <Center>
        <PinInput length={6} type="number" oneTimeCode autoFocus value={code} onChange={setCode} onComplete={(v) => submit(v)} aria-label={t('auth.code')} />
      </Center>
      <Button loading={busy} disabled={code.length !== 6} onClick={() => submit()}>{t('auth.verify')}</Button>
      <Anchor size="sm" ta="center" component="button" onClick={signOut}>{t('common.signOut')}</Anchor>
    </AuthCard>
  );
}

export function ChangePasswordPage({ forced = false }: { forced?: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notify = useNotify();
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== confirm) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/auth/password', { currentPassword: current, newPassword: next });
      notify.ok(t('common.saved'));
      await qc.invalidateQueries({ queryKey: ['me'] });
      if (!forced) navigate(-1);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const form = (
    <form onSubmit={submit}>
      <Stack>
        {forced && <Text size="sm">{t('auth.changePasswordText')}</Text>}
        <ErrorAlert error={error} />
        <PasswordInput label={t('auth.currentPassword')} autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.currentTarget.value)} />
        <PasswordInput label={t('auth.newPassword')} description={t('auth.passwordRule')} autoComplete="new-password" required value={next} onChange={(e) => setNext(e.currentTarget.value)} />
        <PasswordInput label={t('auth.confirmPassword')} autoComplete="new-password" required value={confirm}
          onChange={(e) => setConfirm(e.currentTarget.value)} error={confirm && next !== confirm ? t('auth.passwordsDiffer') : undefined} />
        <Button type="submit" loading={busy}>{t('common.save')}</Button>
      </Stack>
    </form>
  );

  if (forced) return <AuthCard title={t('auth.changePasswordTitle')}>{form}</AuthCard>;
  return (
    <Paper withBorder p="lg" maw={460}>
      <Title order={3} mb="md">{t('common.changePassword')}</Title>
      {form}
    </Paper>
  );
}

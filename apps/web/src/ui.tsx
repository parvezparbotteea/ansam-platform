import { Alert, Badge, Center, Code, Loader, Modal, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, ApiError, type Me } from './api';

export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api.get<Me>('/api/auth/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
  });
}

export function useErrorText() {
  const { t } = useTranslation();
  return (err: unknown) => {
    if (err instanceof ApiError) {
      const key = `errors.${err.code}`;
      // dates sent by the server (2027-01-19) are shown as 19/01/2027
      const params = Object.fromEntries(Object.entries(err.data ?? {}).map(([k, v]) => [k, typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('/') : v]));
      const text = t(key, params);
      return text === key ? t('errors.server_error') : text;
    }
    return t('errors.server_error');
  };
}

export function useNotify() {
  const errorText = useErrorText();
  return {
    ok: (message: string) => notifications.show({ color: 'teal', message }),
    error: (err: unknown) => notifications.show({ color: 'red', message: errorText(err) }),
  };
}

export function ErrorAlert({ error }: { error: unknown }) {
  const errorText = useErrorText();
  if (!error) return null;
  return <Alert color="red" variant="light">{errorText(error)}</Alert>;
}

export function PageLoader() {
  return <Center h={240}><Loader /></Center>;
}

export function StatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  const color = status === 'active' ? 'teal' : status === 'suspended' || status === 'disabled' ? 'orange' : 'gray';
  return <Badge color={color} variant="light">{t(`common.${status}`)}</Badge>;
}

export interface AccessResult { email: string; setupLink?: string | null; password?: string | null }

/** After creating or resetting an account: the invitation was emailed (backup link shown), or the login already existed. */
export function TempPasswordModal({ value, onClose }: { value: AccessResult | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Modal opened={!!value} onClose={onClose} title={value?.setupLink ? t('operator.inviteSentTitle') : value?.password ? t('operator.tempPasswordTitle') : t('operator.accessGrantedTitle')} centered>
      {value && (value.setupLink ? (
        <Stack>
          <Text size="sm">{t('operator.inviteSentText', { email: value.email })}</Text>
          <Text size="xs" c="dimmed">{t('operator.inviteBackup')}</Text>
          <Code block fz="xs" style={{ wordBreak: 'break-all' }}>{value.setupLink}</Code>
        </Stack>
      ) : value.password ? (
        <Stack>
          <Text size="sm">{t('operator.tempPasswordText', { email: value.email })}</Text>
          <Code block fz="lg" ta="center">{value.password}</Code>
        </Stack>
      ) : (
        <Text size="sm">{t('operator.existingUser')}</Text>
      ))}
    </Modal>
  );
}

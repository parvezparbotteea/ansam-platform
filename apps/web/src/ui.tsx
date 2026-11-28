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
      const text = t(key);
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

/** Shows a temporary password once, after creating or resetting an account. */
export function TempPasswordModal({ value, onClose }: { value: { email: string; password: string | null } | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Modal opened={!!value} onClose={onClose} title={t('operator.tempPasswordTitle')} centered>
      {value && (value.password ? (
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

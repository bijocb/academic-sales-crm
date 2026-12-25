'use client';
import QRCode from 'qrcode';
import { useState } from 'react';
import {
  Button,
  Card,
  ErrorText,
  Field,
  Input,
  PageHeader,
  useAction,
  useLoad,
} from '@/components/ui';
import { api } from '@/lib/api';

interface MfaStatus {
  available: boolean;
  enabled: boolean;
  recoveryCodesLeft: number;
}

export default function AccountPage() {
  const status = useLoad(() => api<MfaStatus>('/auth/mfa'));
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const { busy, error, run } = useAction();
  const s = status.data;

  const start = () =>
    run(async () => {
      const r = await api<{ secret: string; otpauthUri: string }>('/auth/mfa/setup', {
        method: 'POST',
        body: { password },
      });
      setSetup({ secret: r.secret, qr: await QRCode.toDataURL(r.otpauthUri, { margin: 1 }) });
      setPassword('');
    });
  const confirm = () =>
    run(async () => {
      const r = await api<{ recoveryCodes: string[] }>('/auth/mfa/enable', {
        method: 'POST',
        body: { code },
      });
      setRecoveryCodes(r.recoveryCodes);
      setSetup(null);
      setCode('');
      await status.reload();
    });
  const disable = () =>
    run(async () => {
      await api('/auth/mfa/disable', { method: 'POST', body: { password, code } });
      setPassword('');
      setCode('');
      setRecoveryCodes(null);
      await status.reload();
    });

  const passwordField = (
    <Field label="Your password">
      <Input
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
    </Field>
  );
  const codeField = (label: string) => (
    <Field label={label}>
      <Input
        autoComplete="one-time-code"
        required
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
    </Field>
  );

  return (
    <>
      <PageHeader title="Account security" />
      <ErrorText error={status.error} />
      {s && (
        <Card>
          <h2 className="mb-2 text-sm font-semibold text-slate-700">Two-step login</h2>
          <p className="mb-4 text-sm text-slate-600">
            {s.enabled
              ? `On. ${s.recoveryCodesLeft} recovery codes left.`
              : 'Off. Turn it on to ask for a code from your phone each time you sign in.'}
          </p>
          {recoveryCodes && (
            <div className="mb-4 rounded-md bg-amber-50 p-3 text-sm" role="status">
              <p className="mb-2 font-medium">
                Save these recovery codes now. They are not shown again, and each works once.
              </p>
              <ul className="grid grid-cols-2 gap-1 font-mono">
                {recoveryCodes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}
          {!s.available && !s.enabled && (
            <p className="text-sm text-slate-600">
              Not available: this server has no SECRETS_KEY yet.
            </p>
          )}
          {s.available && !s.enabled && !setup && (
            <form
              className="max-w-sm space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void start();
              }}
            >
              {passwordField}
              <ErrorText error={error} />
              <Button type="submit" disabled={busy}>
                Set up two-step login
              </Button>
            </form>
          )}
          {!s.enabled && setup && (
            <form
              className="max-w-sm space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void confirm();
              }}
            >
              <p className="text-sm">Scan this with your authenticator app.</p>
              <img
                src={setup.qr}
                alt="QR code for your authenticator app"
                width={180}
                height={180}
              />
              <p className="text-sm break-all">
                Or type this key: <span className="font-mono">{setup.secret}</span>
              </p>
              {codeField('6-digit code from the app')}
              <ErrorText error={error} />
              <Button type="submit" disabled={busy}>
                Turn on
              </Button>
            </form>
          )}
          {s.enabled && (
            <form
              className="max-w-sm space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void disable();
              }}
            >
              {passwordField}
              {codeField('App code or recovery code')}
              <ErrorText error={error} />
              <Button type="submit" variant="danger" disabled={busy}>
                Turn off two-step login
              </Button>
            </form>
          )}
        </Card>
      )}
    </>
  );
}

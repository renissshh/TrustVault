// The last step of each sensitive change on the Security page, shown inside SecureFlow after the security check.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PinSetup } from '@/components/app/secure';
import { ErrorText, BackupCodes, PasswordInput, toast, Field } from '@/components/app/kit';

// Final step of a flow: runs the change, and sends the user back to step 1 if the check expired.
const guarded = (expire, fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (err) {
    if (err.code === 'STEP_UP') return expire();
    throw err;
  }
};

function PasswordChange({ expire, close }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form className="grid gap-4" onSubmit={async (e) => {
      e.preventDefault();
      const { next, again } = Object.fromEntries(new FormData(e.currentTarget));
      if (next !== again) return setError('The two passwords do not match.');
      setBusy(true);
      setError('');
      try {
        await guarded(expire, () => api('/auth/password', { method: 'POST', body: { next } }))();
        toast('Password changed. Other devices were signed out.');
        close();
      } catch (err) { setError(err.message); }
      setBusy(false);
    }}>
      <Field label="New password"><PasswordInput name="next" required minLength={8} strength autoFocus autoComplete="new-password" /></Field>
      <Field label="Type it again" hint="We check it against known data breaches. Other devices are signed out and trusted devices forgotten.">
        <PasswordInput name="again" required autoComplete="new-password" />
      </Field>
      <ErrorText>{error}</ErrorText>
      <Button disabled={busy}>{busy ? 'Saving…' : 'Change password'}</Button>
    </form>
  );
}

function NewBackupCodes({ expire, close }) {
  const { refresh } = useAuth();
  const [codes, setCodes] = useState(null);
  const [error, setError] = useState('');
  if (codes) return <div className="grid gap-4"><BackupCodes codes={codes} /><Button onClick={close}>I saved them</Button></div>;
  return (
    <div className="grid gap-4">
      <p className="text-sm">You will get 8 new one-time codes. <b>Your old codes stop working immediately.</b></p>
      <p className="text-xs text-muted-foreground">Each code signs you in once if you lose your phone. Print them or keep them in a password manager.</p>
      <ErrorText>{error}</ErrorText>
      <Button onClick={async () => {
        try {
          const r = await guarded(expire, () => api('/auth/backup-codes', { method: 'POST' }))();
          if (r) { setCodes(r.backupCodes); refresh(); }
        } catch (err) { setError(err.message); }
      }}>Generate new codes</Button>
    </div>
  );
}

function ForgetDevices({ expire, close }) {
  const [error, setError] = useState('');
  return (
    <div className="grid gap-4">
      <p className="text-sm">Devices you marked "trust this device" skip the email code for 30 days. This makes every device ask for it again.</p>
      <ErrorText>{error}</ErrorText>
      <Button onClick={async () => {
        try {
          const r = await guarded(expire, () => api('/auth/forget-devices', { method: 'POST' }))();
          if (r) { toast('Trusted devices forgotten.'); close(); }
        } catch (err) { setError(err.message); }
      }}>Forget all trusted devices</Button>
    </div>
  );
}

const LOST = ['Every document in your vault is destroyed', 'Shared links and faculty access end'];

function DeleteAccount({ expire }) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  return (
    <div className="grid gap-4">
      <ul className="grid gap-1.5 text-sm">
        {LOST.map((t) => <li key={t} className="flex items-center gap-2"><X className="size-4 shrink-0 rounded-full bg-destructive p-0.5 text-ink" /> {t}</li>)}
        <li className="flex items-center gap-2"><Check className="size-4 shrink-0 rounded-full bg-success p-0.5 text-ink" /> The audit log is kept, as the law requires</li>
      </ul>
      <Field label={<>Type <b className="font-mono">DELETE</b> to confirm</>}><Input value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" autoFocus className="font-mono" /></Field>
      <ErrorText>{error}</ErrorText>
      <Button variant="destructive" disabled={text !== 'DELETE'} onClick={async () => {
        try {
          const r = await guarded(expire, () => api('/auth/delete-account', { method: 'POST', body: { confirm: text } }))();
          if (!r) return;
          await logout();
          toast('Your account was deleted.');
          navigate('/welcome');
        } catch (err) { setError(err.message); }
      }}>Permanently delete my account</Button>
    </div>
  );
}

export const FLOWS = {
  pin: ['Vault PIN', 'New PIN', (ctx) => <PinSetup {...ctx} onDone={ctx.close} />],
  password: ['Change password', 'New password', (ctx) => <PasswordChange {...ctx} />],
  codes: ['New backup codes', 'New codes', (ctx) => <NewBackupCodes {...ctx} />],
  devices: ['Forget trusted devices', 'Forget', (ctx) => <ForgetDevices {...ctx} />],
  remove: ['Delete your account', 'Delete', (ctx) => <DeleteAccount {...ctx} />],
};

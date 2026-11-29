// The dialogs of the Documents page: upload, change type, export by email, share by link.
import { useEffect, useState } from 'react';
import { Upload, Camera, Copy, CheckCircle2 } from 'lucide-react';
import { api, fmtSize, TYPE_LABELS, SECTIONS, NUMBER_FIELD } from '@/lib/api';
import { cn } from '@/lib/utils';
import { burst } from '@/lib/burst';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Modal, ErrorText, PinForm, toast, Field, CheckRow, Callout, copyText } from '@/components/app/kit';

const TWO_SIDED = ['aadhaar', 'license'];

function TypeFields({ type, setType }) {
  const field = NUMBER_FIELD[type];
  return <>
    <Field label="Document type">
      <Select name="type" value={type} onValueChange={setType}>
        <SelectTrigger className="h-10 w-full bg-card"><SelectValue /></SelectTrigger>
        <SelectContent>
          {SECTIONS.map((s) => (
            <SelectGroup key={s.title}>
              <SelectLabel>{s.title}</SelectLabel>
              {s.types.map((t) => <SelectItem key={t} value={t}>{TYPE_LABELS[t]}</SelectItem>)}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </Field>
    <Field label={field.label} hint={SECTIONS.find((s) => s.types.includes(type)).note}>
      <Input key={type} name="number" required={field.required} className="font-mono" placeholder={field.placeholder} autoComplete="off" />
    </Field>
    {import.meta.env.VITE_DEMO && <Callout className="text-xs"><b>Demo site.</b> Upload sample documents only, not your real ID.</Callout>}
    {type === 'aadhaar' && <Callout tone="info" className="text-xs">Privacy tip: upload a <b>Masked Aadhaar</b> (only last 4 digits visible) from myaadhaar.uidai.gov.in.</Callout>}
  </>;
}

// Drag & drop, file picker, or phone camera - with a preview of the chosen file.
function FilePick({ label, file, setFile, optional }) {
  const [preview, setPreview] = useState('');
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!file?.type.startsWith('image/')) return setPreview('');
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <div className="grid gap-2">
      <span className="text-sm font-semibold">{label}{optional && <span className="font-normal text-muted-foreground"> (optional)</span>}</span>
      <label className={cn('group grid cursor-pointer place-items-center gap-1 rounded-xl border border-dashed hover:border-primary border-border bg-muted p-4 text-center transition-colors', file && 'border-solid bg-card', dragging && 'bg-accent text-accent-foreground')}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(e) => { e.preventDefault(); setDragging(false); setFile(e.dataTransfer.files[0]); }}>
        {preview ? <img src={preview} alt="" className="max-h-32 border border-border" /> : <Upload className="size-6 transition-transform duration-300 ease-[var(--ease-spring)] group-hover:-translate-y-1 group-hover:scale-110" />}
        <b className="text-sm break-all">{file ? file.name : 'Tap or drop to upload'}</b>
        <span className="text-xs text-muted-foreground">{file ? fmtSize(file.size) : 'PDF, JPG, PNG, WEBP · up to 10 MB'}</span>
        <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" className="sr-only" onChange={(e) => setFile(e.target.files[0])} />
      </label>
      <div className="flex gap-2">
        <Button asChild size="sm" variant="outline">
          <label><Camera /> Take photo<input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => setFile(e.target.files[0])} /></label>
        </Button>
        {file && <Button type="button" size="sm" variant="ghost" onClick={() => setFile(null)}>Remove</Button>}
      </div>
    </div>
  );
}

export function UploadModal({ onClose, onDone, initialType = 'pan', initialFile = null }) {
  const [type, setType] = useState(NUMBER_FIELD[initialType] ? initialType : 'pan');
  const [file, setFile] = useState(initialFile);
  const [back, setBack] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const twoSided = TWO_SIDED.includes(type);

  const submit = async (e) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const button = e.currentTarget.querySelector('[type=submit]');
    form.set('type', type);
    form.set('file', file);
    if (twoSided && back) form.set('back', back);
    setBusy(true);
    setError('');
    try {
      await api('/documents', { method: 'POST', form });
      burst(button?.getBoundingClientRect(), { size: 0.9 });
      toast('Uploaded and encrypted. Automatic checks are running.');
      onDone();
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };

  return (
    <Modal title="Upload a document" onClose={onClose}>
      <form className="grid gap-4" onSubmit={submit}>
        <TypeFields type={type} setType={setType} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Title (optional)"><Input name="title" placeholder={TYPE_LABELS[type]} /></Field>
          <Field label="Expiry date (optional)"><Input name="expiryDate" type="date" /></Field>
        </div>
        <FilePick label={twoSided ? 'Front side' : 'File'} file={file} setFile={setFile} />
        {twoSided && <FilePick label="Back side" optional file={back} setFile={setBack} />}
        <ErrorText>{error}</ErrorText>
        <Button size="lg" disabled={busy || !file}>{busy ? 'Encrypting & uploading…' : 'Upload securely'}</Button>
      </form>
    </Modal>
  );
}

export function ChangeTypeModal({ doc, onClose, onDone }) {
  const [type, setType] = useState(doc.autoCheck?.detectedType ?? doc.type);
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await api(`/documents/${doc.id}/type`, { method: 'PATCH', body: { ...Object.fromEntries(new FormData(e.currentTarget)), type } });
      toast(`Saved as ${TYPE_LABELS[type]}. Checking again…`);
      onDone();
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <Modal title={`Change type of "${doc.title}"`} onClose={onClose}>
      <form className="grid gap-4" onSubmit={submit}>
        <p className="text-sm text-muted-foreground">The file stays the same. It will be checked again for its new type.</p>
        <TypeFields type={type} setType={setType} />
        <ErrorText>{error}</ErrorText>
        <Button>Save type & re-check</Button>
      </form>
    </Modal>
  );
}

const QUALITY = [['original', 'Original', 'Exact files, no compression'], ['medium', 'Medium', 'Good for email & forms'], ['small', 'Small KB', 'For portals with tight size limits']];

export function ExportModal({ docs, onClose }) {
  const [selected, setSelected] = useState(docs.map((d) => d.id));
  const [result, setResult] = useState(null);
  const toggle = (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const send = async ({ pin, quality, targetKB }) => {
    if (!selected.length) throw new Error('Select at least one document.');
    const limit = quality === 'limit' ? Number(targetKB) : null;
    if (quality === 'limit' && !(limit >= 20 && limit <= 10240)) throw new Error('Type a size limit between 20 and 10240 KB.');
    setResult(await api('/documents/export', { method: 'POST', body: { ids: selected, pin, ...(limit ? { targetKB: limit } : { quality }) } }));
  };

  return (
    <Modal title="Email me my documents" onClose={onClose}>
      {result ? (
        <div className="grid gap-4">
          <Callout tone="ok" className="flex items-center gap-2"><CheckCircle2 className="size-4" /> Sent to {result.sentTo}</Callout>
          <p className="text-sm">{result.summary}</p>
          {result.sizes?.length > 0 && <ul className="grid gap-1 font-mono text-xs text-muted-foreground">{result.sizes.map((x) => <li key={x}>{x}</li>)}</ul>}
          <div className="grid gap-2 border border-border bg-muted p-3">
            <span className="text-sm font-semibold">ZIP password - write it down now, it is not in the email</span>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <code className="font-mono text-lg font-semibold break-all">{result.zipPassword}</code>
              <Button size="sm" variant="outline" onClick={() => copyText(result.zipPassword, 'Password copied.')}><Copy /> Copy</Button>
            </div>
          </div>
          <Callout className="grid gap-1.5 text-xs">
            <b>How to open the ZIP</b>
            <span>It is locked with AES-256, so Windows' own "Extract All" cannot open it. Use the free <a className="font-semibold underline" href="https://www.7-zip.org/" target="_blank" rel="noreferrer">7-Zip</a> (or WinRAR, or your phone's file manager):</span>
            <ol className="ml-4 list-decimal">
              <li>Save the ZIP from the email.</li>
              <li>Right-click it, choose <b>7-Zip → Extract Here</b> (on Windows 11 click <b>Show more options</b> first).</li>
              <li>Type the password above.</li>
            </ol>
          </Callout>
          <Button onClick={onClose}>Done</Button>
        </div>
      ) : (
        <PinForm submitText="Compress, encrypt & email" onSubmit={send}>
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-semibold">Documents</legend>
            {docs.map((d) => (
              <CheckRow key={d.id} checked={selected.includes(d.id)} onChange={() => toggle(d.id)}>{d.title} <span className="text-xs text-muted-foreground">({fmtSize(d.size)})</span></CheckRow>
            ))}
          </fieldset>
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-semibold">File size</legend>
            {QUALITY.map(([value, title, hint]) => (
              <label key={value} className="grid cursor-pointer gap-0.5 rounded-lg border border-border bg-card p-3 transition-[border-color,box-shadow,background-color] duration-200 has-checked:border-primary has-checked:bg-primary/15 has-checked:shadow-glow has-focus-visible:outline-3 has-focus-visible:outline-ring">
                <input type="radio" name="quality" value={value} defaultChecked={value === 'medium'} className="sr-only" />
                <b className="text-sm">{title}</b><span className="text-xs opacity-80">{hint}</span>
              </label>
            ))}
            <label className="grid cursor-pointer gap-1.5 rounded-lg border border-border bg-card p-3 transition-[border-color,box-shadow,background-color] duration-200 has-checked:border-primary has-checked:bg-primary/10 has-checked:shadow-glow">
              <span className="flex items-center gap-2"><input type="radio" name="quality" value="limit" className="sr-only" /><b className="text-sm">Size limit</b><span className="text-xs opacity-80">each file at most</span></span>
              <span className="flex items-center gap-2"><Input name="targetKB" type="number" inputMode="numeric" min={20} max={10240} placeholder="200" className="h-9 w-24 font-mono"
                onFocus={(e) => { e.currentTarget.closest('label').querySelector('input[type=radio]').checked = true; }} /><span className="text-sm font-semibold">KB</span></span>
              <span className="text-xs opacity-80">For forms that say e.g. "max 200 KB". Photos shrink to fit; PDFs only a little.</span>
            </label>
          </fieldset>
        </PinForm>
      )}
    </Modal>
  );
}

export function ShareModal({ doc, onClose }) {
  const [hours, setHours] = useState('24');
  return (
    <Modal title={`Share "${doc.title}"`} onClose={onClose}>
      <PinForm submitText="Send secure link" onSubmit={async (f) => {
        await api('/shares', { method: 'POST', body: { ...f, hours, docId: doc.id } });
        toast(`Secure link emailed to ${f.email}.`);
        onClose();
      }}>
        <p className="text-sm text-muted-foreground">The recipient gets a link and must confirm a code sent to their email. Every view is watermarked with their address.</p>
        <Field label="Recipient email"><Input name="email" type="email" required placeholder="hr@company.com" /></Field>
        <Field label="Link expires after">
          <Select value={hours} onValueChange={setHours}>
            <SelectTrigger className="h-10 w-full bg-card"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="1">1 hour</SelectItem><SelectItem value="24">24 hours</SelectItem><SelectItem value="72">3 days</SelectItem><SelectItem value="168">7 days</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </PinForm>
    </Modal>
  );
}



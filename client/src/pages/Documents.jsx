import { useDeferredValue, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Award, Hourglass, School, BookOpen, Car, CreditCard, FileText, Fingerprint, GraduationCap, Upload, Mail, Eye, Share2, Trash2, Repeat, Lightbulb, FolderLock, Search, ChevronDown, Check, Plus, Lock, Unlock, BadgeCheck,
} from 'lucide-react';
import { api, fmtDate, fmtDay, fmtSize, TYPE_LABELS, SECTIONS } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { useVerifiedCelebration } from '@/lib/confetti';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  useAsync, ErrorText, DocViewer, ScoreBar, CheckList, SkeletonRows, ask, toast, PageHeader, Segmented, Callout, EmptyState, DocStatus, CountUp,
} from '@/components/app/kit';
import { UploadModal, ChangeTypeModal, ExportModal, ShareModal } from '@/components/app/document-modals';

// What a student is expected to keep here. 10th and 12th marksheets are stored, not verified, so storing them counts.
const REQUIRED = ['pan', 'aadhaar', 'class10', 'class12'];
const isDone = (d) => d.status === 'verified' || (['class10', 'class12'].includes(d.type) && d.status === 'stored');
const inSection = (n) => (d) => SECTIONS[n].types.includes(d.type);
const FILTERS = {
  all: ['All', () => true],
  identity: ['Identity', inSection(0)],
  academic: ['Academic', (d) => inSection(1)(d) || inSection(2)(d)],
  other: ['Other', inSection(3)],
  verified: ['Verified', (d) => d.status === 'verified'],
  pending: ['Pending', (d) => d.status === 'pending'],
};
// [icon, one-line hint, colour] for the "add this document" tiles
const TYPE_TILE = {
  pan: [CreditCard, 'Number and card text are checked automatically', 'var(--primary)'],
  aadhaar: [Fingerprint, 'Front and back. Use a masked copy', 'var(--violet)'],
  license: [Car, 'Front and back, with the licence number', 'var(--info)'],
  class10: [School, 'Stored as it is, no checks', '#38bdf8'],
  class12: [BookOpen, 'Stored as it is, no checks', '#a78bfa'],
  marksheet: [GraduationCap, 'Any semester marksheet', 'var(--success)'],
  certificate: [Award, 'Bonafide, course and college certificates', '#fbbf24'],
  other: [FileText, 'Anything else. Stored safely, not verified', 'var(--pink)'],
};
const TYPE_TONE = { pan: 'bg-linear-to-r from-primary to-success', aadhaar: 'bg-linear-to-r from-violet to-info', license: 'bg-info', class10: 'bg-info', class12: 'bg-pink', marksheet: 'bg-linear-to-r from-success to-primary', certificate: 'bg-success', other: 'bg-muted' };

// Plain-language advice for each failed automatic check.
const TIPS = [
  ['readable', 'Retake the photo in good light, flat on a table, with all 4 corners visible and no glare.'],
  ['resolution', 'Use a sharper photo or scan (at least 1000 pixels wide).'],
  ['number appears', 'Check that the number you typed matches the card exactly. Use "Change type" to fix it.'],
  ['name appears', 'Your profile name must match the card. You can correct it on the Security page.'],
  ['keywords', 'Make sure the whole card is in the photo, including the printed header.'],
  ['editing software', 'Upload the original photo or PDF, not a copy edited in an app.'],
  ['modified after', 'Download a fresh copy of the PDF from the official source (e.g. DigiLocker) and upload that.'],
  ['unique', 'This exact file already exists in another account. Contact your administrator if that is a mistake.'],
];
const tipsFor = (checks = []) => [...new Set(checks.filter((c) => !c.ok).map((c) => TIPS.find(([k]) => c.name.toLowerCase().includes(k))?.[1]).filter(Boolean))];

function DocCard({ d, i = 0, open, onToggle, onAction }) {
  const suggested = d.autoCheck?.detectedType;
  const tips = d.autoCheck?.state === 'done' && d.status === 'rejected' ? tipsFor(d.autoCheck.checks) : [];
  return (
    <article data-spot data-tilt="translateY(-4px)" style={{ '--i': i }} className={cn('vc-card grid gap-3 overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-brutal', d.status === 'verified' && 'is-verified', d.tampered && 'border-destructive')}>
      <div className={cn('vc-band relative flex flex-wrap items-center justify-between gap-2 overflow-hidden border-b border-border px-4 py-2 text-ink', TYPE_TONE[d.type], d.type === 'other' && 'text-foreground')}>
        <span className="vc-sheen" aria-hidden="true" />
        <span className="font-mono text-[11px] font-semibold tracking-widest uppercase">{TYPE_LABELS[d.type]}{d.sides > 1 && ' · front + back'}</span>
        <span className="flex gap-1.5">{d.tampered && <Badge variant="destructive">Tampered</Badge>}<DocStatus status={d.status} /></span>
      </div>
      <div className="grid gap-3 px-4 pb-4">
        <div>
          <h3 className="flex items-center gap-2 text-lg leading-tight">{d.title}{d.status === 'verified' && <span className="vc-seal" role="img" aria-label="Verified"><BadgeCheck className="size-4" /></span>}</h3>
          <p className="text-xs text-muted-foreground"><span className="font-mono">{d.numberMasked || d.originalName}</span> · {fmtSize(d.size)} · {fmtDate(d.createdAt)}{d.expiryDate && <> · expires {fmtDay(d.expiryDate)}</>}</p>
        </div>
        {suggested && d.status !== 'verified' && (
          <Callout className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>This looks like a <b>{TYPE_LABELS[suggested]}</b>, not "{TYPE_LABELS[d.type]}".</span>
            <Button size="sm" variant="secondary" onClick={() => onAction('retype', d)}>Change type</Button>
          </Callout>
        )}
        {tips.length > 0 && (
          <div className="grid gap-1 border border-border bg-muted p-3 text-xs">
            <b className="flex items-center gap-1.5"><Lightbulb className="size-4" /> How to improve this score</b>
            <ul className="grid list-disc gap-1 pl-5">{tips.map((t) => <li key={t}>{t}</li>)}</ul>
          </div>
        )}
        <button type="button" className="flex w-fit items-center gap-2 text-xs font-semibold" onClick={onToggle} aria-expanded={open}>
          {d.type === 'other' ? 'Originality check' : 'Automatic checks'} <ScoreBar check={d.autoCheck} /> <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} />
        </button>
        {open && <>
          {d.autoCheck?.state === 'done' && <p className="text-xs text-muted-foreground">TrustVault read this file and compared it with the official format of a {TYPE_LABELS[d.type]} and with your other documents. The score is the share of checks passed. It is verified only if every check passes.</p>}
          <CheckList checks={d.autoCheck?.checks} />
          <p className="font-mono text-[11px] break-all text-muted-foreground">Digital fingerprint (SHA-256): {d.sha256}</p>
        </>}
        {d.status === 'pending' && (
          <p className="flex items-start gap-2 text-xs text-muted-foreground"><Hourglass className="mt-px size-3.5 shrink-0 text-warning" />
            Checking now. It is verified automatically if every check passes - usually within a minute.</p>
        )}
        {d.status === 'rejected' && d.reviewNote && <ErrorText>{d.reviewNote} Upload a clearer copy to try again.</ErrorText>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => onAction('view', d)}><Eye /> View</Button>
          <Button size="sm" variant="outline" onClick={() => onAction('share', d)}><Share2 /> Share</Button>
          {d.status !== 'verified' && !suggested && d.autoCheck?.state !== 'running' && <Button size="sm" variant="outline" onClick={() => onAction('retype', d)}><Repeat /> Change type</Button>}
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => onAction('delete', d)} aria-label={`Delete ${d.title}`}><Trash2 /> Delete</Button>
        </div>
      </div>
    </article>
  );
}

// Guess a document type from a dropped file's name ("Aadhaar front.jpg" -> aadhaar); PAN when nothing matches.
const guessType = (name = '') => {
  const n = name.toLowerCase();
  if (/aadha?r|uidai/.test(n)) return 'aadhaar';
  if (/licen[cs]e|\bdl\b|driving/.test(n)) return 'license';
  if (/10th|class ?10|sslc|x[ _-]?std/.test(n)) return 'class10';
  if (/12th|class ?12|hsc|plus ?two/.test(n)) return 'class12';
  if (/mark ?sheet|semester|grade/.test(n)) return 'marksheet';
  if (/certificate|bonafide|bonafied/.test(n)) return 'certificate';
  if (/\bpan\b|pan[ _-]?card/.test(n)) return 'pan';
  return 'pan';
};

const NODE = {
  verified: ['Verified', 'var(--success)'], stored: ['Stored', 'var(--success)'], pending: ['Checking…', '#fbbf24'],
  rejected: ['Not verified · retry', 'var(--destructive)'], missing: ['Add it', 'var(--muted-foreground)'],
};

// The vault at a glance: completion ring, the required documents as a step track, and live counts.
function VaultStatus({ list, required, onAdd }) {
  const stateOf = (t) => {
    const mine = list.filter((d) => d.type === t);
    if (mine.some((d) => d.status === 'verified')) return 'verified';
    if (mine.some(isDone)) return 'stored';
    if (mine.some((d) => d.status === 'pending')) return 'pending';
    return mine.length ? 'rejected' : 'missing';
  };
  const states = required.map((t) => [t, stateOf(t)]);
  const done = states.filter(([, s]) => s === 'verified' || s === 'stored').length;
  const pct = Math.round((done / required.length) * 100);
  const n = (s) => list.filter((d) => d.status === s).length;
  const stats = [['In your vault', list.length, 'var(--primary)'], ['Verified', n('verified'), 'var(--success)'], ['Checking', n('pending'), '#fbbf24'], ['Not verified', n('rejected'), 'var(--destructive)']];
  return (
    <section className="vs" aria-label="Vault status">
      <div className="vs-ring" style={{ '--p': pct }} role="img" aria-label={`${done} of ${required.length} required documents done`}>
        <svg viewBox="0 0 120 120">
          <defs><linearGradient id="vs-g" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="var(--primary)" /><stop offset="0.6" stopColor="var(--violet)" /><stop offset="1" stopColor="var(--pink)" /></linearGradient></defs>
          <circle cx="60" cy="60" r="52" className="vs-track-c" />
          <circle cx="60" cy="60" r="52" className="vs-run" pathLength="100" />
          <g className="vs-ticks">{Array.from({ length: 24 }, (_, i) => <line key={i} x1="60" y1="2" x2="60" y2={i % 6 ? 6 : 9} transform={`rotate(${i * 15} 60 60)`} />)}</g>
        </svg>
        <span className="vs-core">
          {pct === 100 ? <Lock className="size-6" /> : <Unlock className="size-6" />}
          <b>{pct}<small>%</small></b>
          <em>{pct === 100 ? 'sealed' : 'complete'}</em>
        </span>
      </div>

      <div className="grid min-w-0 gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xl">{pct === 100 ? 'Your vault is complete' : `${required.length - done} document${required.length - done === 1 ? '' : 's'} to go`}</h2>
          <span className="font-mono text-xs text-muted-foreground">{done} of {required.length} done</span>
        </div>
        <ol className="vs-steps" style={{ '--n': required.length, '--frac': done / required.length }}>
          {states.map(([t, s], i) => {
            const [Icon] = TYPE_TILE[t];
            const [label, tone] = NODE[s];
            const act = s === 'missing' || s === 'rejected';
            const inner = <>
              <span className="vs-node">{s === 'verified' || s === 'stored' ? <Check className="size-5" /> : <Icon className="size-5" />}</span>
              <b>{TYPE_LABELS[t]}</b><small>{label}</small>
            </>;
            return (
              <li key={t} style={{ '--c': tone, '--i': i }} className={cn('vs-step', s)}>
                {act ? <button type="button" onClick={() => onAdd(t)} aria-label={`Upload your ${TYPE_LABELS[t]}`}>{inner}</button> : <div>{inner}</div>}
              </li>
            );
          })}
        </ol>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {stats.map(([label, value, tone]) => (
            <span key={label} className="vs-stat" style={{ '--c': tone }}><b><CountUp value={value} /></b><small>{label}</small></span>
          ))}
        </div>
      </div>
    </section>
  );
}

export default function Documents() {
  const { data, loading, error, reload } = useAsync(() => api('/documents'));
  const [params, setParams] = useSearchParams();
  // ?upload=pan (from the dashboard) opens the upload window straight away
  const [modal, setModal] = useState(() => (params.get('upload') ? { kind: 'upload', type: params.get('upload') } : null)); // { kind, doc }
  useEffect(() => { if (params.has('upload')) setParams({}, { replace: true }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [open, setOpen] = useState(null);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query.trim()); // typing stays instant; the list catches up
  const list = data ?? [];
  const { user } = useAuth();
  useVerifiedCelebration(data, user.id, (fresh) => toast(`${fresh[0].title} was verified.`));

  useEffect(() => { window.addEventListener('tv-live', reload); return () => window.removeEventListener('tv-live', reload); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // While OCR checks are running, refresh every 3 seconds.
  const running = list.some((d) => d.autoCheck?.state === 'running');
  useEffect(() => {
    if (!running) return;
    const t = setInterval(reload, 3000);
    return () => clearInterval(t);
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps

  const staff = user.role !== 'student';
  const required = staff ? ['pan', 'aadhaar', 'license'] : REQUIRED;
  const sections = staff ? SECTIONS.filter((s) => s.types.includes('pan') || s.types.includes('other')) : SECTIONS;
  const close = () => setModal(null);
  const upload = (type, file) => setModal({ kind: 'upload', type, file });

  // Drag a file anywhere on the page: a "drop to upload" overlay; dropped on a slot, it takes that slot's type.
  const [dragging, setDragging] = useState(false);
  useEffect(() => { document.body.classList.toggle('is-dragging-file', dragging); return () => document.body.classList.remove('is-dragging-file'); }, [dragging]);
  useEffect(() => {
    if (modal) return undefined;
    let depth = 0;
    const hasFile = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
    const enter = (e) => { if (!hasFile(e)) return; depth += 1; setDragging(true); };
    const leave = (e) => { if (!hasFile(e)) return; depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
    const over = (e) => { if (hasFile(e)) e.preventDefault(); };
    const drop = (e) => {
      if (!hasFile(e)) return;
      e.preventDefault(); depth = 0; setDragging(false);
      const file = e.dataTransfer.files[0];
      if (!file) return;
      const slot = e.target.closest?.('[data-drop-type]')?.dataset.dropType;
      upload(slot ?? guessType(file.name), file);
    };
    window.addEventListener('dragenter', enter); window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over); window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragenter', enter); window.removeEventListener('dragleave', leave); window.removeEventListener('dragover', over); window.removeEventListener('drop', drop); };
  }, [modal]);
  const done = () => { close(); reload(); };
  const onAction = async (kind, doc) => {
    if (kind !== 'delete') return setModal({ kind, doc });
    const ok = await ask({ title: 'Delete document?', message: `"${doc.title}" will be permanently removed from your vault. This cannot be undone.`, confirmText: 'Delete', danger: true });
    if (!ok) return;
    await api(`/documents/${doc.id}`, { method: 'DELETE' });
    toast('Document deleted.');
    reload();
  };

  const shown = list.filter((d) => FILTERS[filter][1](d)
    && (!search || `${d.title} ${TYPE_LABELS[d.type]} ${d.numberMasked} ${d.originalName}`.toLowerCase().includes(search.toLowerCase())));
  const grouped = filter === 'all' && !search;
  const card = (d, i) => <DocCard key={d.id} d={d} i={i} open={open === d.id} onToggle={() => setOpen(open === d.id ? null : d.id)} onAction={onAction} />;
  const grid = 'grid items-start gap-4 lg:grid-cols-2 2xl:grid-cols-3';

  return (
    <div className="grid gap-8">
      <PageHeader
        icon={FolderLock}
        kicker="Encrypted vault"
        title="My Documents"
        actions={<>
          <Button variant="outline" disabled={!list.length} onClick={() => setModal({ kind: 'export' })}><Mail /> Email me a ZIP</Button>
          <Button onClick={() => setModal({ kind: 'upload' })}><Upload /> Upload document</Button>
        </>}
      >
        AES-256 encrypted · SHA-256 fingerprinted · checked for originality.
      </PageHeader>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented label="Filter documents" value={filter} onChange={setFilter}
          options={Object.entries(FILTERS).map(([k, [label, test]]) => [k, label, list.filter(test).length])} />
        <label className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" className="pl-9" placeholder="Search title, type or number…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search documents" />
        </label>
      </div>

      {!loading && <VaultStatus list={list} required={required} onAdd={(t) => upload(t)} />}

      <ErrorText>{error}</ErrorText>
      {loading && <SkeletonRows rows={3} />}

      {!loading && grouped && sections.map((s) => {
        const docs = list.filter((d) => s.types.includes(d.type));
        return (
          <section key={s.title} className="grid gap-4">
            <div>
              <h2 className="flex items-center gap-2 text-2xl">{s.title} <span className="rounded-full bg-muted px-2.5 font-mono text-sm text-muted-foreground">{docs.length}</span></h2>
              <p className="text-sm text-muted-foreground">{s.note}</p>
            </div>
            {docs.length > 0 && <div className={grid}>{docs.map(card)}</div>}
            {!docs.length && (
              <div className="dt">
                {s.types.map((t) => {
                  const [Icon, hint, tone] = TYPE_TILE[t];
                  return (
                    <button key={t} type="button" style={{ '--c': tone }} data-drop-type={t} onClick={() => upload(t)}>
                      <span className="dt-icon"><Icon className="size-6" /></span>
                      <span><b>{TYPE_LABELS[t]}</b><small>{hint}</small><small className="dt-drop">Click, or drop a file here</small></span>
                      <span className="plus"><Plus className="size-4" /></span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
      {!loading && !grouped && (
        shown.length
          ? <div className={grid}>{shown.map(card)}</div>
          : <EmptyState icon={Search} title="Nothing found">No documents match{search && <> "<b>{search}</b>"</>}.</EmptyState>
      )}

      {modal?.kind === 'upload' && <UploadModal onClose={close} onDone={done} initialType={modal.type} initialFile={modal.file} />}
      {dragging && (
        <div className="vd-drop" aria-hidden="true">
          <div className="vd-drop-pill">
            <span className="vd-drop-ring"><Upload className="size-6" /></span>
            <span><b>Drop to upload into your vault</b><small>Drop it on a glowing slot to choose the type, or anywhere and the type is guessed from the file name.</small></span>
          </div>
        </div>
      )}
      {modal?.kind === 'retype' && <ChangeTypeModal doc={modal.doc} onClose={close} onDone={done} />}
      {modal?.kind === 'export' && <ExportModal docs={list} onClose={close} />}
      {modal?.kind === 'view' && <DocViewer doc={modal.doc} onClose={close} />}
      {modal?.kind === 'share' && <ShareModal doc={modal.doc} onClose={close} />}
    </div>
  );
}

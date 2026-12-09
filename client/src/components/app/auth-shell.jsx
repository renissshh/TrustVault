// The two-column frame of the sign-in, sign-up and session-expired pages: the story on the left, the form on the right.
import { motion, MotionConfig } from 'motion/react';
import { Lock, Smartphone, Link2, ScanLine } from 'lucide-react';
import { Brand } from '@/components/app/brand';
import { ThemeToggle } from '@/components/app/account';
import { Aurora, Words } from '@/lib/fx';
import { IdCard } from '@/components/app/id-card';

const PROOF = [[Lock, 'AES-256 encrypted vault'], [Smartphone, 'Google Authenticator 2FA'], [Link2, 'Tamper-evident hash ledger'], [ScanLine, 'Verified automatically by checks']];

export function AuthShell({ children }) {
  return (
    <MotionConfig reducedMotion="user">
      <div className="relative grid min-h-dvh overflow-hidden lg:grid-cols-2">
        <Aurora />
        <div className="bg-grid pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_left,black,transparent_70%)]" aria-hidden="true" />
        <aside aria-label="About TrustVault" className="relative hidden h-dvh flex-col gap-8 p-10 lg:flex">
          <Brand to="/welcome" />
          <div className="grid gap-8">
            <h1 className="text-6xl leading-[1.02]">
              <Words text="Your identity." /><br />
              <Words text="Verified. Vaulted." className="text-gradient" delay={0.25} />
            </h1>
            <ul className="flex max-w-2xl flex-wrap gap-3">
              {PROOF.map(([Icon, text], i) => (
                <motion.li key={text} className="glass flex w-fit items-center gap-3 rounded-full border border-border px-4 py-2 text-sm font-semibold shadow-brutal"
                  initial={{ opacity: 0, x: -30 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.6 + i * 0.12, type: 'spring', stiffness: 260, damping: 20 }} whileHover={{ x: 8 }}>
                  <Icon className="size-4 text-primary" /> {text}
                </motion.li>
              ))}
            </ul>
          </div>
          {/* a blank sample ID card: hover it and the automatic check verifies it. It fills whatever height is left. */}
          <div className="min-h-0 flex-1 [container-type:size]" style={{ '--idc-w': 'min(440px, 100cqw, calc((100cqh - 34px) * 1.586))' }}>
            <IdCard className="h-full justify-items-start" />
          </div>
          <p className="font-mono text-xs tracking-widest text-muted-foreground uppercase">Sessions end after 60 minutes · every view is logged</p>
        </aside>
        <main className="relative grid content-start gap-8 p-4 sm:p-10 lg:content-center">
          <div className="flex items-center justify-between lg:justify-end">
            <Brand to="/welcome" className="lg:hidden" />
            <ThemeToggle />
          </div>
          <motion.div layout className="neon-ring glass mx-auto w-full max-w-md rounded-3xl border border-border p-6 text-card-foreground shadow-brutal-lg sm:p-8"
            initial={{ opacity: 0, y: 30, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ type: 'spring', stiffness: 220, damping: 22 }}>
            {children}
          </motion.div>
        </main>
      </div>
    </MotionConfig>
  );
}

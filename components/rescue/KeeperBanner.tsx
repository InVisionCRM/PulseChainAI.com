'use client';

// The keeper's heartbeat, pinned to the top of the Rescue Wall: a countdown to
// the next scheduled sweep beside the fuel runway, and — one tap — a drawer
// that walks through good accounting and lays out the record, the fuel and the
// keeper wallet.
//
// Honesty rules, the same ones KeeperPanel carries:
// - The countdown and the beats on the trace are the cron's SCHEDULE
//   (lib/hex/keeperSchedule.ts). The page cannot see whether a run found work
//   or succeeded, so nothing here claims it did — it says "next sweep".
// - Every figure is as of page load and says so. The page is ~1.9 MB gzipped
//   per refresh (measured 2026-12-01: every rescue ships with it), so it is
//   not re-fetched on a timer; only the clock is live.
// - A fuel figure that could not be read draws as a dash.
//
// Motion is transform, opacity and clip-path only. The trace drifts by moving
// one composited layer once a second with a 1 s linear transition — no 60 fps
// re-render (the wall's old infinite loop read as the page glitching).
// The entrance classes are in the server HTML, so the load animation starts
// on first paint rather than blinking out and back in at hydration. Reduced
// motion gets the settled state with every animation off.

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { IconAlertTriangle, IconChevronDown } from '@tabler/icons-react';
import CountUp from '@/components/hex-strategist/CountUp';
import { EASE, useSettled } from '@/components/hex/Instruments';
import { fmtHex } from '@/lib/hex/hexDay';
import { nextSweep, sweepsBetween } from '@/lib/hex/keeperSchedule';
import { KeeperAddress, compact, fuelOutlook, type KeeperFuel } from './KeeperPanel';

const BG = '#050b14';
const ACCENT = '#2cc4b2';
/** 7.3:1 on BG; the page's own dark-mode red is 4.2:1 here. */
const LOW = '#fb7185';
const MINUTE = 60_000;
const MONO = '[font-family:var(--font-jetbrains-mono)]';

/** The panel is always dark, so it pins the theme tokens its children read. */
const DARK_TOKENS = {
  ['--text' as string]: '#ffffff',
  ['--text-muted' as string]: 'rgba(255,255,255,0.72)',
  ['--text-faint' as string]: 'rgba(255,255,255,0.50)',
  ['--line' as string]: 'rgba(255,255,255,0.10)',
  ['--surface-2' as string]: 'rgba(255,255,255,0.04)',
} as CSSProperties;

export interface KeeperBannerStats {
  rescues: number;
  wallets: number;
  /** The stakers' half of every penalty the rescues settled, in HEX. */
  toStakersHex: number;
  /** Unix ms of the newest rescue on record; null when there is none. */
  lastRescueAt: number | null;
}

/** Wall-clock ms on each whole second; null until mounted, so the server render
 *  and hydration agree. A tab coming back from the background ticks at once. */
function useSecond(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    let id = 0;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      id = window.setTimeout(tick, 1000 - (t % 1000) + 8);
    };
    tick();
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      clearTimeout(id);
      tick();
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      clearTimeout(id);
      document.removeEventListener('visibilitychange', wake);
    };
  }, []);
  return now;
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

const ago = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / MINUTE));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} days ago`;
};

const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Each character in its own slot; a changed one rolls in from above. */
function Digits({ text }: { text: string }) {
  return (
    <span className="inline-flex" aria-hidden="true">
      {text.split('').map((ch, i) => (
        <span key={i} className="relative inline-block overflow-hidden">
          <span key={ch} className="kb-roll inline-block">{ch}</span>
        </span>
      ))}
    </span>
  );
}

/* ───────────────────────────────── trace ───────────────────────────────── */

const H = 36;
const BASE = 23;
/** Half the width of one beat, and how far left of the pen a new one lands so
 *  it appears whole instead of creeping out from under the clip. */
const HALF = 13;
const LEAD = 16;
const BEAT = 'M-13 0 Q-10 -4.5 -7.5 0 L-4 0 L-2.4 3 L0 -17 L2.4 6.5 L4.6 0 L7.5 0 Q10.5 -5.5 13 0';

/**
 * The scheduled sweeps as an ECG trace: one beat per sweep, drifting left as
 * time passes, newest at the pen on the right. Positions are laid out on a
 * fixed time axis from `origin` and the whole layer is translated, so a second
 * passing moves one composited layer rather than redrawing the line.
 */
function Trace({ now, every, origin, glide, urgent }: { now: number; every: number; origin: number; glide: boolean; urgent: boolean }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const span = every * 1.5 * MINUTE;
  const k = w > LEAD ? (w - LEAD) / span : 0;
  const from = now - span - every * MINUTE;
  const beats = sweepsBetween(from, now, every);
  // The svg starts at `left` on the layer's time axis and its contents are
  // drawn relative to that, so re-anchoring it each second moves nothing on
  // screen; only the layer's transform moves, and that glides.
  const left = (from - origin) * k;
  const x = (t: number) => (t - origin) * k - left;
  // The line runs a little past the pen so the 1 s glide never shows its end.
  const end = x(now) + LEAD + 60;
  let d = `M0 ${BASE}`;
  for (const b of beats) d += ` L${(x(b) - HALF).toFixed(2)} ${BASE} M${(x(b) + HALF).toFixed(2)} ${BASE}`;
  d += ` L${end.toFixed(2)} ${BASE}`;
  const shift = w - LEAD - (now - origin) * k;
  const live = beats.length > 0 && beats[beats.length - 1] > origin ? beats[beats.length - 1] : null;

  return (
    <div className="relative min-w-0 flex-1" style={{ height: H }}>
      <div
        ref={wrap}
        className="kb-wipe absolute inset-0 overflow-hidden"
        style={{ maskImage: 'linear-gradient(to right, transparent 0, #000 24%)', WebkitMaskImage: 'linear-gradient(to right, transparent 0, #000 24%)' }}
      >
        {w > 0 && (
          <div
            className="absolute inset-y-0 left-0"
            style={{
              transform: `translateX(${shift.toFixed(2)}px)`,
              transition: glide ? 'transform 1s linear' : undefined,
              willChange: glide ? 'transform' : undefined,
            }}
          >
            <svg
              width={Math.ceil(end)}
              height={H}
              className="absolute top-0 block overflow-visible"
              style={{ left: `${left.toFixed(2)}px`, filter: `drop-shadow(0 0 3px ${ACCENT}88)` }}
              aria-hidden="true"
            >
              <path d={d} fill="none" stroke={ACCENT} strokeOpacity={0.55} strokeWidth={1.4} strokeLinecap="round" />
              {beats.map((b, i) => (
                <g key={b} transform={`translate(${x(b).toFixed(2)} ${BASE})`}>
                  <path
                    d={BEAT}
                    fill="none"
                    stroke={ACCENT}
                    strokeWidth={1.8}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    className="kb-beat"
                    style={{ animationDelay: b > origin ? '0s' : `${0.95 + i * 0.14}s` }}
                  />
                </g>
              ))}
            </svg>
          </div>
        )}
      </div>
      {/* The pen: where "now" is drawn. It breathes, and quickens in the last ten seconds. */}
      <span className="pointer-events-none absolute right-0 h-0 w-0" style={{ top: BASE }} aria-hidden="true">
        <span
          className={`absolute -left-[7px] -top-[7px] h-[14px] w-[14px] rounded-full ${urgent ? 'kb-breathe-fast' : 'kb-breathe'}`}
          style={{ background: `radial-gradient(circle, ${ACCENT}aa 0%, ${ACCENT}00 70%)` }}
        />
        <span className="kb-pen absolute -left-[2.5px] -top-[2.5px] h-[5px] w-[5px] rounded-full" style={{ background: ACCENT, boxShadow: `0 0 8px ${ACCENT}` }} />
        {glide && live != null && now - live < 2500 && (
          <span
            key={live}
            className="kb-ripple absolute rounded-full border"
            style={{ left: -LEAD - 18, top: -18, width: 36, height: 36, borderColor: ACCENT }}
          />
        )}
      </span>
    </div>
  );
}

/* ───────────────────────────────── banner ──────────────────────────────── */

export function KeeperBanner({
  address,
  fuel,
  cadenceMin,
  stats,
}: {
  address: string;
  fuel: KeeperFuel;
  cadenceMin: number;
  stats: KeeperBannerStats;
}) {
  const now = useSecond();
  // `instant` = the reader asked for reduced motion. CSS turns the keyframes
  // off for them; this turns off what JS adds (glide, ripple, edge light).
  const { instant } = useSettled();
  const [origin] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  // Bumped on every open so the drawer's entrance replays each time.
  const [opens, setOpens] = useState(0);
  const [maxH, setMaxH] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const drawerId = useId();

  const { left, low } = fuelOutlook(fuel);
  const next = now != null ? nextSweep(now, cadenceMin) : null;
  const remaining = now != null && next != null ? next - now : null;
  const urgent = remaining != null && remaining <= 10_000;
  const latest = now != null ? sweepsBetween(now - 2500, now, cadenceMin)[0] : undefined;
  const beatNow = !instant && latest != null && latest > origin;

  const close = useCallback(() => {
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
  }, []);

  const openDrawer = () => {
    const b = bar.current?.getBoundingClientRect().bottom ?? 0;
    // Room below the bar, less the mobile bottom nav (h-16 + its 1px border).
    const navH = window.matchMedia('(min-width: 768px)').matches ? 16 : 65 + 12;
    setMaxH(Math.max(240, window.innerHeight - b - navH));
    setOpens((n) => n + 1);
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    drawer.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  // Explicit leading: the body's 1.75rem line-height would otherwise make every
  // 9px label a 28px line and the bar half as tall again.
  const label = `font-poppins text-[9px] font-semibold uppercase leading-[1.25] tracking-[0.18em] text-[var(--text-faint)] md:text-[10px]`;

  return (
    <div className="sticky top-0 z-40" style={DARK_TOKENS}>
      <style>{`
        @keyframes kb-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
        .kb-in { animation: kb-in 0.6s ${EASE} both; }
        @keyframes kb-roll { from { opacity: 0; transform: translateY(-60%); } to { opacity: 1; transform: none; } }
        .kb-roll { animation: kb-roll 0.38s ${EASE} both; }
        @keyframes kb-wipe { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
        .kb-wipe { animation: kb-wipe 1.1s ${EASE} 0.2s both; }
        @keyframes kb-beat { 0% { transform: scaleY(0); } 55% { transform: scaleY(1.22); } 78% { transform: scaleY(0.93); } 100% { transform: scaleY(1); } }
        .kb-beat { transform-origin: 0 0; animation: kb-beat 0.7s cubic-bezier(0.34, 1.56, 0.64, 1) both; }
        @keyframes kb-breathe { 0%, 100% { opacity: 0.35; transform: scale(0.8); } 50% { opacity: 1; transform: scale(1.25); } }
        .kb-breathe { animation: kb-breathe 2.6s ease-in-out infinite; }
        .kb-breathe-fast { animation: kb-breathe 0.9s ease-in-out infinite; }
        @keyframes kb-pen { from { opacity: 0; transform: scale(0); } to { opacity: 1; transform: none; } }
        .kb-pen { animation: kb-pen 0.5s ${EASE} 1.2s both; }
        @keyframes kb-ripple { from { opacity: 0.9; transform: scale(0.3); } to { opacity: 0; transform: scale(2.6); } }
        .kb-ripple { animation: kb-ripple 1.2s ${EASE} both; }
        @keyframes kb-sweep { from { transform: translateX(-100%); opacity: 1; } to { transform: translateX(250%); opacity: 0.2; } }
        .kb-sweep { animation: kb-sweep 1.5s ${EASE} both; }
        @keyframes kb-node { from { background: transparent; color: rgba(255,255,255,0.5); box-shadow: 0 0 0 0 ${ACCENT}00; } to { background: ${ACCENT}; color: ${BG}; box-shadow: 0 0 14px 2px ${ACCENT}66; } }
        .kb-node { animation: kb-node 0.45s ${EASE} both; }
        @keyframes kb-rail-y { from { transform: scaleY(0); } to { transform: none; } }
        @keyframes kb-rail-x { from { transform: scaleX(0); } to { transform: none; } }
        .kb-rail { transform-origin: top left; background: linear-gradient(180deg, ${ACCENT}, ${ACCENT}55); animation: kb-rail-y 0.3s ease-out both; }
        @media (min-width: 768px) { .kb-rail { background: linear-gradient(90deg, ${ACCENT}, ${ACCENT}55); animation-name: kb-rail-x; } }
        @media (prefers-reduced-motion: reduce) {
          .kb-in, .kb-roll, .kb-wipe, .kb-beat, .kb-breathe, .kb-breathe-fast, .kb-pen, .kb-ripple, .kb-sweep, .kb-node, .kb-rail { animation: none !important; }
          .kb-node { background: ${ACCENT}; color: ${BG}; }
        }
      `}</style>

      {/* Dims the page while the drawer is open; a tap anywhere on it closes. */}
      <div
        aria-hidden="true"
        onClick={close}
        className="fixed inset-0 -z-10 bg-black/60"
        style={{
          opacity: open ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
          transition: instant ? undefined : `opacity ${open ? 0.5 : 0.35}s ${EASE}`,
        }}
      />

      {/* ── the bar ── */}
      <div
        ref={bar}
        className="relative border-b backdrop-blur-md"
        style={{ background: `${BG}f0`, borderColor: `${ACCENT}2e` }}
      >
        <div
          className="pointer-events-none absolute inset-0"
          style={{ background: `radial-gradient(60% 140% at 0% 50%, ${ACCENT}1f 0%, transparent 70%)` }}
        />
        <button
          ref={toggle}
          type="button"
          onClick={() => (open ? close() : openDrawer())}
          aria-expanded={open}
          aria-controls={drawerId}
          className="relative mx-auto flex w-full max-w-5xl items-center gap-3 px-4 py-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#2cc4b2]/60 md:gap-5 md:px-6 md:py-2"
        >
          {/* countdown */}
          <span className="kb-in shrink-0" style={{ animationDelay: '0.05s' }}>
            <span className={`block ${label}`}>Next sweep</span>
            <span
              className={`${MONO} block text-[21px] font-bold leading-[1.15] tabular-nums md:text-[24px]`}
              style={{
                color: urgent ? ACCENT : '#ffffff',
                textShadow: urgent ? `0 0 14px ${ACCENT}99` : 'none',
                transition: instant ? undefined : `color 0.4s ${EASE}, text-shadow 0.4s ${EASE}`,
              }}
            >
              <Digits text={remaining != null ? mmss(remaining) : '--:--'} />
              <span className="sr-only">{remaining != null ? `Next scheduled sweep in ${mmss(remaining)}` : 'Next scheduled sweep'}</span>
            </span>
          </span>

          {/* the heartbeat */}
          {now != null ? (
            <Trace now={now} every={cadenceMin} origin={origin} glide={!instant} urgent={urgent} />
          ) : (
            <span className="min-w-0 flex-1" style={{ height: H }} />
          )}

          {/* rescued — desktop only, the bar stays one row on a phone */}
          <span className="kb-in hidden shrink-0 lg:block" style={{ animationDelay: '0.15s' }}>
            <span className={`block ${label}`}>Rescued</span>
            <span className={`${MONO} block text-[15px] font-semibold leading-tight text-white tabular-nums`}>
              {stats.rescues.toLocaleString('en-US')}
            </span>
          </span>

          {/* fuel */}
          <span className="kb-in shrink-0 text-right md:text-left" style={{ animationDelay: '0.22s' }}>
            <span className={`flex items-center justify-end gap-1 md:justify-start ${label}`}>
              {low && <IconAlertTriangle className="h-3 w-3" style={{ color: LOW }} aria-hidden="true" />}
              {low ? <span style={{ color: LOW }}>Fuel low</span> : 'Fuel left'}
            </span>
            <span
              className={`${MONO} block text-[15px] font-semibold leading-tight tabular-nums`}
              style={{ color: low ? LOW : '#ffffff' }}
            >
              {left?.head ?? '—'}
            </span>
            <span className={`${MONO} block text-[10px] leading-[1.1] text-[var(--text-muted)] tabular-nums`}>
              {fuel.balancePls != null ? `${compact(fuel.balancePls)} PLS` : '— PLS'}
            </span>
          </span>

          {/* keeper wallet — from sm up; on a phone it is one tap away in the drawer */}
          <span className="kb-in hidden shrink-0 sm:block" style={{ animationDelay: '0.3s' }}>
            <span className={`block ${label}`}>Keeper</span>
            <span className={`${MONO} block text-[13px] font-medium leading-tight text-white`}>{shortAddr(address)}</span>
          </span>

          <span className="kb-in flex shrink-0 items-center gap-1" style={{ animationDelay: '0.36s' }}>
            <span className="font-poppins hidden text-[11px] font-semibold text-[var(--text-muted)] md:inline">{open ? 'Close' : 'Details'}</span>
            <IconChevronDown
              className="h-4 w-4"
              style={{
                color: ACCENT,
                transform: open ? 'rotate(180deg)' : 'none',
                transition: instant ? undefined : `transform 0.45s ${EASE}`,
              }}
              aria-hidden="true"
            />
          </span>
        </button>

        {/* A light runs along the bar's edge on each scheduled sweep. */}
        <div className="pointer-events-none absolute inset-x-0 -bottom-px h-px overflow-hidden" aria-hidden="true">
          {beatNow && (
            <div
              key={latest}
              className="kb-sweep h-px w-2/5"
              style={{ background: `linear-gradient(90deg, transparent, ${ACCENT}, transparent)` }}
            />
          )}
        </div>
      </div>

      {/* ── the drawer ── */}
      <div
        id={drawerId}
        ref={drawer}
        role="region"
        aria-label="The keeper, in full"
        tabIndex={-1}
        inert={!open}
        className="absolute inset-x-0 top-full outline-none"
        style={{
          clipPath: open ? 'inset(0 0 0 0)' : 'inset(0 0 100% 0)',
          transition: instant ? undefined : `clip-path ${open ? 0.62 : 0.38}s ${EASE}`,
        }}
      >
        <div
          className="overflow-y-auto overscroll-contain border-b shadow-[0_24px_60px_-12px_rgba(0,0,0,0.8)]"
          style={{
            maxHeight: maxH ?? undefined,
            borderColor: `${ACCENT}2e`,
            background: [
              `radial-gradient(70% 60% at 100% 0%, ${ACCENT}14 0%, transparent 70%)`,
              `linear-gradient(${ACCENT}0b 1px, transparent 1px)`,
              `linear-gradient(90deg, ${ACCENT}0b 1px, transparent 1px)`,
              BG,
            ].join(', '),
            backgroundSize: 'auto, 22px 22px, 22px 22px, auto',
          }}
        >
          {opens > 0 && (
            <DrawerBody
              key={opens}
              address={address}
              fuel={fuel}
              cadenceMin={cadenceMin}
              stats={stats}
              now={now}
              onClose={close}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────────────── drawer ──────────────────────────────── */

function Section({ title, aside, delay, children }: { title: string; aside?: string; delay: number; children: ReactNode }) {
  return (
    <section className="kb-in" style={{ animationDelay: `${delay}s` }}>
      <h3 className={`${MONO} flex items-baseline gap-2 text-[10px] font-semibold uppercase tracking-[0.2em]`} style={{ color: ACCENT }}>
        {title}
        {aside && <span className="font-poppins normal-case tracking-normal text-[var(--text-faint)]">{aside}</span>}
      </h3>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Fig({ label, children, sub, tone }: { label: string; children: ReactNode; sub?: string; tone?: 'low' }) {
  return (
    <div className="min-w-0">
      <div className="font-poppins text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--text-faint)]">{label}</div>
      <div className={`${MONO} mt-1 truncate text-[20px] font-bold leading-none tabular-nums md:text-[22px]`} style={{ color: tone === 'low' ? LOW : '#ffffff' }}>
        {children}
      </div>
      {sub && <div className="font-poppins mt-1 text-[11px] leading-snug text-[var(--text-muted)]">{sub}</div>}
    </div>
  );
}

function DrawerBody({
  address,
  fuel,
  cadenceMin,
  stats,
  now,
  onClose,
}: {
  address: string;
  fuel: KeeperFuel;
  cadenceMin: number;
  stats: KeeperBannerStats;
  now: number | null;
  onClose: () => void;
}) {
  const { left, low, dryOn } = fuelOutlook(fuel);
  const int = (n: number) => Math.round(n).toLocaleString('en-US');
  const steps = [
    { head: 'It matures', line: 'The term ends. For 14 days the owner can end it with nothing lost.' },
    { head: 'Then it bleeds', line: 'From the 15th day late, HEX takes 1/700th of principal + interest every day, until none is left.' },
    { head: 'Anyone can freeze it', line: 'Good accounting can be run on any matured stake, by anyone. It locks the penalty where it stands. Nothing moves to the caller — the HEX stays the owner’s.' },
    { head: 'The keeper runs it', line: `Every ${cadenceMin} minutes, on the keeper’s own gas: most HEX protected per unit of gas first, never inside the grace, never twice.` },
  ];

  return (
    <div className="mx-auto w-full max-w-5xl space-y-7 px-4 pb-5 pt-5 md:px-6 md:pb-7 md:pt-6">
      <Section title="How good accounting works" delay={0.08}>
        <ol className="grid gap-4 md:grid-cols-4 md:gap-5">
          {steps.map((s, i) => (
            <li key={s.head} className="relative pl-9 md:pl-0 md:pt-9">
              {/* From this dot to the next: down the gap on a phone, across it from md. */}
              {i < steps.length - 1 && (
                <span
                  aria-hidden="true"
                  className="kb-rail absolute -bottom-4 left-[11px] top-[23px] w-px md:-right-5 md:bottom-auto md:left-[23px] md:top-[11px] md:h-px md:w-auto"
                  style={{ animationDelay: `${0.42 + i * 0.2}s` }}
                />
              )}
              <span
                className={`${MONO} kb-node absolute left-0 top-0 flex h-[23px] w-[23px] items-center justify-center rounded-full border text-[11px] font-bold`}
                style={{ borderColor: ACCENT, animationDelay: `${0.3 + i * 0.2}s` }}
              >
                {i + 1}
              </span>
              <div className="font-jost text-[15px] font-bold leading-tight text-white">{s.head}</div>
              <p className="font-poppins mt-1 text-[12px] leading-relaxed text-[var(--text-muted)]">{s.line}</p>
            </li>
          ))}
        </ol>
        <p className="font-poppins mt-4 rounded-lg border px-3 py-2 text-[11.5px] leading-relaxed text-[var(--text-muted)]" style={{ borderColor: `${ACCENT}26`, background: `${ACCENT}0a` }}>
          The penalty a freeze locks in is paid out on the spot: half minted to the Origin address, half into that day’s payout to stakers.
        </p>
      </Section>

      <div className="grid gap-7 md:grid-cols-2 md:gap-8">
        <Section title="On record" aside={now != null ? `as of ${ago(now - fuel.measuredAt)} · reload for the latest` : undefined} delay={0.18}>
          <div className="grid grid-cols-2 gap-x-4 gap-y-4">
            <Fig label="Stakes rescued">
              <CountUp value={stats.rescues} format={int} />
            </Fig>
            <Fig label="Wallets saved">
              <CountUp value={stats.wallets} format={int} />
            </Fig>
            <Fig label="Paid to stakers" sub="HEX · their half of the penalties">
              <CountUp value={stats.toStakersHex} format={fmtHex} />
            </Fig>
            <Fig
              label="Last rescue"
              sub={
                stats.lastRescueAt != null
                  ? new Date(stats.lastRescueAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' }) + ' UTC'
                  : undefined
              }
            >
              {stats.lastRescueAt != null && now != null ? ago(now - stats.lastRescueAt) : '—'}
            </Fig>
          </div>
        </Section>

        <Section title="Fuel" aside="the keeper’s gas" delay={0.26}>
          <div className="grid grid-cols-2 gap-x-4 gap-y-4">
            <Fig label="In the wallet" sub="PLS">
              {fuel.balancePls != null ? <CountUp value={fuel.balancePls} format={int} /> : '—'}
            </Fig>
            <Fig label={low ? 'Lasts about · low' : 'Lasts about'} sub={left ? `${left.sub}${dryOn ? ` · ~${dryOn}` : ''}` : 'not enough data'} tone={low ? 'low' : undefined}>
              {left?.head ?? '—'}
            </Fig>
            <Fig
              label="Burning"
              sub={fuel.windowDays != null ? `PLS a day · last ${Math.round(fuel.windowDays)} days` : 'PLS a day'}
            >
              {fuel.plsPerDay != null ? compact(fuel.plsPerDay) : '—'}
            </Fig>
            <Fig label="Per rescue" sub={`PLS · ${compact(fuel.spentPls)} spent on ${fuel.rescueCount.toLocaleString('en-US')}`}>
              {fuel.plsPerRescue != null ? `≈ ${int(fuel.plsPerRescue)}` : '—'}
            </Fig>
          </div>
          <p className="font-poppins mt-3 text-[11px] text-[var(--text-faint)]">
            An estimate at the recent pace. A day with a backlog of matured stakes can burn many times more.
          </p>
        </Section>
      </div>

      <Section title="Keeper wallet" aside="send PLS, it becomes gas" delay={0.34}>
        <KeeperAddress address={address} />
        <p className="font-poppins mt-2 text-[11.5px] text-[var(--text-muted)]">
          A donation toward rescue gas — not an investment, nothing owed back.
        </p>
      </Section>

      <div className="kb-in flex justify-center" style={{ animationDelay: '0.42s' }}>
        <button
          type="button"
          onClick={onClose}
          className="font-poppins flex items-center gap-1.5 rounded-full border px-4 py-1.5 text-[12px] font-semibold text-[var(--text-muted)] transition-colors hover:text-white"
          style={{ borderColor: `${ACCENT}40` }}
        >
          Close <IconChevronDown className="h-3.5 w-3.5 rotate-180" style={{ color: ACCENT }} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

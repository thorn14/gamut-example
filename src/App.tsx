import { useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { generateCSS } from '@gamut-all/core';
import type { TokenRegistry, VisionMode } from '@gamut-all/core';
import { TokenProvider, StackLayer, TokenizedText, useTokenContext } from '@gamut-all/react';

// ── Types ─────────────────────────────────────────────────────────────────────

type ThemeMode = 'light' | 'dark' | 'ambient' | 'system';
type ContrastPreference = 'auto' | 'aa' | 'aaa';
type ResolvedBg = 'light' | 'dark' | 'ambient';
type NavPage = 'Dashboard' | 'Reports' | 'Users' | 'Settings' | 'Matrix' | 'Combos';
type Coordinates = { latitude: number; longitude: number };

const RAD = Math.PI / 180;
const J1970 = 2440588;
const J2000 = 2451545;
const J0 = 0.0009;

// ── Solar math (ambient mode) ─────────────────────────────────────────────────

function toJulian(date: Date): number {
  return (date.getTime() / 86400000) - 0.5 + J1970;
}
function fromJulian(j: number): Date {
  return new Date((j + 0.5 - J1970) * 86400000);
}
function toDays(date: Date): number {
  return toJulian(date) - J2000;
}
function solarMeanAnomaly(days: number): number {
  return RAD * (357.5291 + 0.98560028 * days);
}
function eclipticLongitude(M: number): number {
  const c = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  return M + c + RAD * 102.9372 + Math.PI;
}
function declination(lambda: number): number {
  return Math.asin(Math.sin(lambda) * Math.sin(RAD * 23.4397));
}
function julianCycle(days: number, lw: number): number {
  return Math.round(days - J0 - lw / (2 * Math.PI));
}
function approxTransit(ht: number, lw: number, n: number): number {
  return J0 + (ht + lw) / (2 * Math.PI) + n;
}
function solarTransitJ(ds: number, M: number, lambda: number): number {
  return J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * lambda);
}
function hourAngle(h: number, lat: number, decl: number): number | null {
  const cosH = (Math.sin(h) - Math.sin(lat) * Math.sin(decl)) / (Math.cos(lat) * Math.cos(decl));
  return (cosH < -1 || cosH > 1) ? null : Math.acos(cosH);
}
function getSunriseSunset(now: Date, coords: Coordinates): { sunrise: Date; sunset: Date } | null {
  const lw = -coords.longitude * RAD;
  const lat = coords.latitude * RAD;
  const days = toDays(now);
  const n = julianCycle(days, lw);
  const ds = approxTransit(0, lw, n);
  const M = solarMeanAnomaly(ds);
  const lambda = eclipticLongitude(M);
  const decl = declination(lambda);
  const noonJ = solarTransitJ(ds, M, lambda);
  const w = hourAngle(-0.833 * RAD, lat, decl);
  if (w === null) return null;
  const setJ = solarTransitJ(approxTransit(w, lw, n), M, lambda);
  return { sunrise: fromJulian(noonJ - (setJ - noonJ)), sunset: fromJulian(setJ) };
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
function fallbackAmbientMix(now: Date): number {
  const h = now.getHours() + now.getMinutes() / 60;
  return clamp(Math.sin(((h - 6) / 12) * Math.PI), 0, 1);
}
function resolveAmbientMix(now: Date, coords: Coordinates | null): number {
  if (!coords) return fallbackAmbientMix(now);
  const sun = getSunriseSunset(now, coords);
  if (!sun) return fallbackAmbientMix(now);
  const tw = 90 * 60 * 1000;
  const t = now.getTime();
  const rise = sun.sunrise.getTime();
  const set = sun.sunset.getTime();
  if (t <= rise - tw || t >= set + tw) return 0;
  if (t >= rise + tw && t <= set - tw) return 1;
  if (t < rise + tw) return clamp((t - (rise - tw)) / (2 * tw), 0, 1);
  return clamp(((set + tw) - t) / (2 * tw), 0, 1);
}
function mixToTokenBg(mix: number): ResolvedBg {
  if (mix >= 0.66) return 'light';
  if (mix <= 0.33) return 'dark';
  return 'ambient';
}

// ── OS/preference hooks ───────────────────────────────────────────────────────

function useSystemBg(): 'light' | 'dark' {
  const [bg, setBg] = useState<'light' | 'dark'>(() =>
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  );
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setBg(mq.matches ? 'dark' : 'light');
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return bg;
}

function usePrefersHighContrast(): boolean {
  const [hc, setHc] = useState(() =>
    window.matchMedia('(prefers-contrast: more)').matches ||
    window.matchMedia('(forced-colors: active)').matches
  );
  useEffect(() => {
    const more = window.matchMedia('(prefers-contrast: more)');
    const forced = window.matchMedia('(forced-colors: active)');
    const update = () => setHc(more.matches || forced.matches);
    more.addEventListener('change', update);
    forced.addEventListener('change', update);
    return () => { more.removeEventListener('change', update); forced.removeEventListener('change', update); };
  }, []);
  return hc;
}

function useSolarMix(enabled: boolean): number {
  const [coords, setCoords] = useState<Coordinates | null>(null);
  const [mix, setMix] = useState(() => fallbackAmbientMix(new Date()));
  useEffect(() => {
    if (!enabled || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (p) => setCoords({ latitude: p.coords.latitude, longitude: p.coords.longitude }),
      () => {},
      { enableHighAccuracy: false, maximumAge: 3_600_000, timeout: 10_000 },
    );
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    const update = () => setMix(resolveAmbientMix(new Date(), coords));
    update();
    const id = window.setInterval(update, 60_000);
    return () => window.clearInterval(id);
  }, [enabled, coords]);
  return mix;
}

function useAmbientBg(enabled: boolean): ResolvedBg {
  const mix = useSolarMix(enabled);
  return mixToTokenBg(mix);
}

function useRootBg(theme: ThemeMode): ResolvedBg {
  const sys = useSystemBg();
  const amb = useAmbientBg(theme === 'ambient');
  if (theme === 'system') return sys;
  if (theme === 'ambient') return amb;
  return theme;
}


// ── Icons ─────────────────────────────────────────────────────────────────────

function SunIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="12" cy="12" r="5" />
      <line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" />
      <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
      <line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" />
      <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
    </svg>
  );
}
function MoonIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}
function MonitorIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <rect x="2" y="3" width="20" height="14" rx="2" /><line x1="8" y1="21" x2="16" y2="21" /><line x1="12" y1="17" x2="12" y2="21" />
    </svg>
  );
}
function SunCloudIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M12 2v2M4.93 4.93l1.41 1.41M2 12h2M4.93 19.07l1.41-1.41" />
      <circle cx="12" cy="9" r="3" />
      <path d="M6 19a4 4 0 0 1 0-8 5 5 0 0 1 9.9-1A3 3 0 0 1 21 13v0a3 3 0 0 1-3 3H6z" />
    </svg>
  );
}

// ── Theme toggle ──────────────────────────────────────────────────────────────

const THEME_OPTIONS: { value: ThemeMode; label: string; Icon: () => JSX.Element }[] = [
  { value: 'light',   label: 'Light',   Icon: SunIcon },
  { value: 'dark',    label: 'Dark',    Icon: MoonIcon },
  { value: 'ambient', label: 'Ambient', Icon: SunCloudIcon },
  { value: 'system',  label: 'System',  Icon: MonitorIcon },
];

function ThemeToggle({ theme, onChange }: { theme: ThemeMode; onChange: (t: ThemeMode) => void }) {
  return (
    <div style={{ display: 'flex', background: 'rgba(128,128,128,0.1)', borderRadius: 8, padding: 3, gap: 2, border: '1px solid rgba(128,128,128,0.15)' }}>
      {THEME_OPTIONS.map(({ value, label, Icon }) => {
        const active = theme === value;
        return (
          <button key={value} onClick={() => onChange(value)} title={label} style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '4px 10px', borderRadius: 5, border: active ? '1px solid var(--fg-accent)' : '1px solid transparent', background: active ? 'rgba(128,128,128,0.14)' : 'transparent', color: active ? 'var(--fg-primary)' : 'var(--fg-secondary)', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit', fontWeight: active ? 600 : 400, transition: 'all 0.15s' }}>
            <Icon />{label}
          </button>
        );
      })}
    </div>
  );
}

// ── Contrast toggle ───────────────────────────────────────────────────────────

function ContrastToggle({ preference, onChange }: { preference: ContrastPreference; onChange: (p: ContrastPreference) => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ color: 'var(--fg-tertiary)', fontSize: 11 }}>Contrast:</span>
      <div style={{ display: 'flex', background: 'rgba(128,128,128,0.1)', borderRadius: 7, padding: 2, gap: 2, border: '1px solid rgba(128,128,128,0.2)' }}>
        {(['auto', 'aa', 'aaa'] as ContrastPreference[]).map((opt) => {
          const active = preference === opt;
          return (
            <button key={opt} onClick={() => onChange(opt)} style={{ padding: '3px 8px', borderRadius: 5, border: active ? '1px solid var(--fg-accent)' : '1px solid transparent', background: active ? 'rgba(128,128,128,0.16)' : 'transparent', color: active ? 'var(--fg-primary)' : 'var(--fg-secondary)', cursor: 'pointer', fontSize: 11, fontFamily: 'inherit', fontWeight: active ? 600 : 400, transition: 'all 0.15s' }}>
              {opt.toUpperCase()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ToneToggle({
  preference,
  resolvedMode,
  modes,
  onChange,
}: {
  preference: string;
  resolvedMode: string;
  modes: string[];
  onChange: (next: string) => void;
}) {
  const options = ['auto', ...modes];
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ color: 'var(--fg-tertiary)', fontSize: 11 }}>Tone:</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 2, background: 'rgba(128,128,128,0.1)', borderRadius: 7, padding: 2, border: '1px solid rgba(128,128,128,0.2)' }}>
        {options.map((opt) => {
          const active = preference === opt;
          const label = opt === 'auto' ? `Auto(${resolvedMode})` : opt;
          return (
            <button
              key={opt}
              onClick={() => onChange(opt)}
              style={{
                padding: '3px 8px',
                borderRadius: 5,
                border: active ? '1px solid var(--fg-accent)' : '1px solid transparent',
                background: active ? 'rgba(128,128,128,0.16)' : 'transparent',
                color: active ? 'var(--fg-primary)' : 'var(--fg-secondary)',
                cursor: 'pointer',
                fontSize: 11,
                fontFamily: 'inherit',
                fontWeight: active ? 600 : 400,
                transition: 'all 0.15s',
                textTransform: 'capitalize',
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── Vision toggle ─────────────────────────────────────────────────────────────

const VISION_MODES: VisionMode[] = ['default', 'deuteranopia', 'protanopia', 'tritanopia'];

function VisionToggle() {
  const { visionMode, setVisionMode } = useTokenContext();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ color: 'var(--fg-tertiary)', fontSize: 11 }}>Vision:</span>
      {VISION_MODES.map((m) => (
        <button key={m} onClick={() => setVisionMode(m)} style={{ padding: '3px 9px', borderRadius: 20, border: '1px solid', borderColor: visionMode === m ? 'var(--fg-accent)' : 'rgba(128,128,128,0.25)', background: visionMode === m ? 'rgba(128,128,128,0.14)' : 'transparent', color: visionMode === m ? 'var(--fg-accent)' : 'var(--fg-secondary)', cursor: 'pointer', fontSize: 11, fontFamily: 'inherit', transition: 'all 0.15s' }}>
          {m}
        </button>
      ))}
    </div>
  );
}

// ── Sidebar ───────────────────────────────────────────────────────────────────

const NAV_ITEMS: { page: NavPage }[] = [
  { page: 'Dashboard' },
  { page: 'Reports' },
  { page: 'Users' },
  { page: 'Settings' },
  { page: 'Matrix' },
  { page: 'Combos' },
];

function Sidebar({
  activePage,
  onNavChange,
}: {
  activePage: NavPage;
  onNavChange: (p: NavPage) => void;
}) {
  return (
    <StackLayer
      stack="card"
      as="nav"
      style={{
        background: 'var(--bg-surface)',
        width: 192,
        flexShrink: 0,
        padding: '20px 10px',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        borderRight: '1px solid rgba(128,128,128,0.12)',
      }}
    >
      <div style={{ color: 'var(--fg-primary)', fontWeight: 800, fontSize: 15, letterSpacing: '-0.02em', padding: '0 8px 16px', borderBottom: '1px solid rgba(128,128,128,0.1)', marginBottom: 8 }}>
        ACME Co.
      </div>

      {NAV_ITEMS.map(({ page }) => {
        const active = page === activePage;
        return (
          <button
            key={page}
            onClick={() => onNavChange(page)}
            style={{
              display: 'flex',
              width: '100%',
              textAlign: 'left',
              padding: '8px 10px',
              borderRadius: 7,
              border: active ? '1px solid rgba(128,128,128,0.2)' : '1px solid transparent',
              background: active ? 'rgba(128,128,128,0.1)' : 'transparent',
              color: active ? 'var(--fg-primary)' : 'var(--fg-secondary)',
              cursor: 'pointer',
              fontFamily: 'inherit',
              fontSize: 13,
              fontWeight: active ? 600 : 400,
              transition: 'all 0.15s',
            }}
          >
            {page}
          </button>
        );
      })}
    </StackLayer>
  );
}

// ── Shared primitives ─────────────────────────────────────────────────────────

function TokenSwatch({ varName, label }: { varName: string; label: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 7 }}>
      <div style={{ width: 26, height: 26, borderRadius: 5, background: `var(${varName})`, border: '1px solid rgba(128,128,128,0.2)', flexShrink: 0 }} />
      <div>
        <div style={{ color: 'var(--fg-primary)', fontSize: 12, fontWeight: 500 }}>{label}</div>
        <div style={{ color: 'var(--fg-tertiary)', fontSize: 10, fontFamily: 'monospace' }}>{varName}</div>
      </div>
    </div>
  );
}

// ── Tooltip ───────────────────────────────────────────────────────────────────

function Tooltip({ children, content }: { children: React.ReactNode; content: React.ReactNode }) {
  const [visible, setVisible] = useState(false);
  return (
    <div
      style={{ position: 'relative', display: 'inline-block' }}
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
    >
      {children}
      {visible && (
        <div
          data-stack="tooltip"
          style={{
            position: 'absolute',
            bottom: 'calc(100% + 8px)',
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'var(--bg-surface)',
            border: '1px solid rgba(128,128,128,0.15)',
            borderRadius: 8,
            padding: '8px 12px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.15)',
            zIndex: 200,
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          {content}
        </div>
      )}
    </div>
  );
}

function panel(extra?: CSSProperties): CSSProperties {
  return { background: 'var(--bg-surface)', borderRadius: 10, padding: 18, border: '1px solid rgba(128,128,128,0.12)', ...extra };
}

function AlertRow({ type, message }: { type: 'success' | 'error' | 'info'; message: string }) {
  const varMap = { success: '--fg-success', error: '--fg-error', info: '--fg-accent' };
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '9px 12px', borderRadius: 7, background: 'rgba(128,128,128,0.06)', border: '1px solid rgba(128,128,128,0.1)', marginBottom: 7 }}>
      <span style={{ color: `var(${varMap[type]})`, fontSize: 10, marginTop: 2 }}>●</span>
      <span style={{ color: 'var(--fg-primary)', fontSize: 13 }}>{message}</span>
    </div>
  );
}

// ── Size contrast panel ───────────────────────────────────────────────────────

function SizeContrastPanel({ registry, bg }: { registry: TokenRegistry; bg: ResolvedBg }) {
  const surfaceHex = registry.backgrounds.get(bg)?.surfaces.get('card')?.hex ?? '#f1f5f9';
  const labelColor = textOn(surfaceHex);

  const sizes: Array<{ key: string; label: string; note: string }> = [
    { key: `fgTertiary__20px__${bg}__card__default`, label: '20px',  note: 'normal text · needs 4.5:1' },
    { key: `fgTertiary__24px__${bg}__card__default`, label: '24px',  note: 'large text  · needs 3:1' },
  ];

  const variants = sizes.map(({ key, label, note }) => ({
    label,
    note,
    variant: registry.variantMap.get(key as Parameters<typeof registry.variantMap.get>[0]),
  }));

  return (
    <StackLayer stack="card" style={panel({ marginBottom: 14 })}>
      <div style={{ color: 'var(--fg-primary)', fontWeight: 600, fontSize: 13, marginBottom: 4 }}>
        Size-Dependent Contrast
      </div>
      <div style={{ color: 'var(--fg-tertiary)', fontSize: 11, lineHeight: 1.6, marginBottom: 14 }}>
        WCAG 2.1 requires 4.5:1 for text under 24px but only 3:1 at 24px and above.
        The same token (<code style={{ color: 'var(--fg-accent)', fontFamily: 'monospace' }}>fgTertiary</code>, step 5 preferred)
        resolves to a different color depending on font size — automatically.
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        {variants.map(({ label, note, variant }) => {
          if (!variant) return null;
          const { hex, step, compliance: { value } } = variant;
          return (
            <div key={label} style={{ background: surfaceHex, borderRadius: 8, padding: '14px 16px', border: '1px solid rgba(128,128,128,0.12)' }}>
              <div style={{ color: labelColor, fontSize: 9, fontFamily: 'monospace', opacity: 0.55, marginBottom: 10 }}>{note}</div>
              <div style={{ color: hex, fontSize: parseInt(label), lineHeight: 1, marginBottom: 10, fontWeight: 500 }}>
                Ag
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <code style={{ color: labelColor, fontSize: 9, fontFamily: 'monospace', opacity: 0.6 }}>{hex} · step {step}</code>
                <code style={{ color: '#22c55e', fontSize: 9, fontFamily: 'monospace' }}>{value.toFixed(2)}:1 ✓</code>
              </div>
            </div>
          );
        })}
      </div>
    </StackLayer>
  );
}

// ── Pages ─────────────────────────────────────────────────────────────────────

function DashboardPage({ registry, bg }: { registry: TokenRegistry; bg: ResolvedBg }) {
  const [modalOpen, setModalOpen] = useState(false);
  return (
    <>
      <div style={{ marginBottom: 24 }}>
        <TokenizedText token="fgPrimary" as="h1" style={{ fontSize: 22, fontWeight: 700, marginBottom: 4 }}>Dashboard</TokenizedText>
        <TokenizedText token="fgSecondary" as="p" style={{ fontSize: 13 }}>
          Welcome back. Here's what's happening at ACME Co.
        </TokenizedText>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(155px, 1fr))', gap: 12, marginBottom: 20 }}>
        {[
          { label: 'Revenue',      value: '$84.2k', change: '↑ 12%', positive: true,  tip: 'vs $75.1k last month' },
          { label: 'Active Users', value: '2,841',  change: '↑ 5%',  positive: true,  tip: 'vs 2,706 last month' },
          { label: 'Churn Rate',   value: '1.4%',   change: '↑ 0.2%', positive: false, tip: 'vs 1.2% last month' },
          { label: 'NPS',          value: '72',     change: '↑ 3pts', positive: true,  tip: 'vs 69 last month' },
        ].map((s) => (
          <StackLayer key={s.label} stack="card" style={{ ...panel(), padding: '14px 16px' }}>
            <div style={{ color: 'var(--fg-secondary)', fontSize: 11, marginBottom: 6 }}>{s.label}</div>
            <Tooltip content={
              <div>
                <div style={{ color: 'var(--fg-tertiary', fontSize: 10, marginBottom: 2 }}>{s.label}</div>
                <div style={{ color: s.positive ? 'var(--fg-success)' : 'var(--fg-error)', fontSize: 13, fontWeight: 600 }}>{s.tip}</div>
              </div>
            }>
              <div style={{ color: 'var(--fg-primary)', fontSize: 20, fontWeight: 700, marginBottom: 4, cursor: 'default' }}>{s.value}</div>
            </Tooltip>
            <div style={{ color: s.positive ? 'var(--fg-success)' : 'var(--fg-error)', fontSize: 11, fontWeight: 500 }}>{s.change}</div>
          </StackLayer>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 14 }}>
        <StackLayer stack="card" style={panel()}>
          <div style={{ color: 'var(--fg-primary)', fontWeight: 600, fontSize: 13, marginBottom: 12 }}>Recent Alerts</div>
          <AlertRow type="success" message="Deployment to production succeeded" />
          <AlertRow type="error"   message="API latency spike — P95 > 800ms" />
          <AlertRow type="info"    message="New milestone: 3,000 signups" />
        </StackLayer>
        <StackLayer stack="card" style={panel()}>
          <div style={{ color: 'var(--fg-primary)', fontWeight: 600, fontSize: 13, marginBottom: 12 }}>Active Tokens</div>
          <TokenSwatch varName="--fg-primary"   label="fgPrimary" />
          <TokenSwatch varName="--fg-secondary" label="fgSecondary" />
          <TokenSwatch varName="--fg-accent"    label="fgAccent" />
          <TokenSwatch varName="--fg-success"   label="fgSuccess" />
          <TokenSwatch varName="--fg-error"     label="fgError" />
        </StackLayer>
      </div>

      <SizeContrastPanel registry={registry} bg={bg} />

      <StackLayer stack="card" style={panel({ marginBottom: 14 })}>
        <div style={{ color: 'var(--fg-primary)', fontWeight: 600, fontSize: 13, marginBottom: 10 }}>Interaction States</div>
        <div style={{ display: 'flex', gap: 20 }}>
          {['View report →', 'Export CSV →', 'Open docs →'].map((label) => (
            <a key={label} href="#" onClick={(e) => e.preventDefault()} className="acme-link" style={{ color: 'var(--fg-link)', fontSize: 13, textDecoration: 'underline' }}>{label}</a>
          ))}
        </div>
        <style>{`.acme-link { transition: color 0.15s; } .acme-link:hover { color: var(--fg-link-hover) !important; } .acme-link:active { color: var(--fg-link-active) !important; }`}</style>
        <div style={{ color: 'var(--fg-tertiary)', fontSize: 10, marginTop: 8, fontFamily: 'monospace' }}>--fg-link · --fg-link-hover · --fg-link-active</div>
      </StackLayer>

      <StackLayer stack="card" style={panel()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ color: 'var(--fg-primary)', fontWeight: 600, fontSize: 13 }}>Elevation Demo</div>
          <button
            onClick={() => setModalOpen(true)}
            style={{ padding: '6px 14px', borderRadius: 7, border: '1px solid var(--fg-accent)', background: 'transparent', color: 'var(--fg-accent)', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}
          >
            Open modal
          </button>
        </div>

        {/* Tooltip demo row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12, padding: '10px 12px', borderRadius: 7, background: 'rgba(128,128,128,0.05)', border: '1px solid rgba(128,128,128,0.08)' }}>
          <span style={{ color: 'var(--fg-secondary)', fontSize: 11 }}>Hover a token to see its tooltip:</span>
          {(['--fg-primary', '--fg-accent', '--fg-success', '--fg-error'] as const).map((v) => (
            <Tooltip key={v} content={
              <div>
                <div style={{ color: 'var(--fg-primary)', fontSize: 12, fontWeight: 600, fontFamily: 'monospace' }}>{v}</div>
                <div style={{ color: 'var(--fg-secondary)', fontSize: 10, marginTop: 2 }}>data-stack="tooltip"</div>
              </div>
            }>
              <div style={{ width: 22, height: 22, borderRadius: 5, background: `var(${v})`, cursor: 'default', border: '1px solid rgba(128,128,128,0.2)' }} />
            </Tooltip>
          ))}
        </div>

        <div style={{ color: 'var(--fg-tertiary)', fontSize: 11, lineHeight: 1.6 }}>
          Cards use <code style={{ color: 'var(--fg-accent)', fontFamily: 'monospace' }}>data-stack="card"</code>.
          Tooltips use <code style={{ color: 'var(--fg-accent)', fontFamily: 'monospace' }}>data-stack="tooltip"</code>.
          The modal uses <code style={{ color: 'var(--fg-accent)', fontFamily: 'monospace' }}>data-stack="modal"</code>.
          No <code style={{ color: 'var(--fg-accent)', fontFamily: 'monospace' }}>data-bg</code> needed on any of them.
        </div>
      </StackLayer>

      {/* Modal overlay — data-stack="modal" only, no data-bg */}
      {modalOpen && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setModalOpen(false)}
        >
          <div
            data-stack="modal"
            style={{ background: 'var(--bg-surface)', borderRadius: 14, padding: 28, width: 420, maxWidth: '90vw', boxShadow: '0 20px 40px rgba(0,0,0,0.4)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <div style={{ color: 'var(--fg-primary)', fontSize: 17, fontWeight: 700 }}>Revenue Details</div>
              <Tooltip content={
                <div>
                  <div style={{ color: 'var(--fg-primary)', fontSize: 12, fontWeight: 600 }}>data-stack="tooltip"</div>
                  <div style={{ color: 'var(--fg-secondary)', fontSize: 10, marginTop: 2 }}>inside a modal — one step higher</div>
                </div>
              }>
                <div style={{ width: 16, height: 16, borderRadius: '50%', border: '1px solid var(--fg-tertiary)', color: 'var(--fg-tertiary)', fontSize: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'default', flexShrink: 0 }}>?</div>
              </Tooltip>
            </div>
            <div style={{ color: 'var(--fg-secondary)', fontSize: 13, lineHeight: 1.6, marginBottom: 16 }}>
              This panel has <code style={{ color: 'var(--fg-accent)', fontSize: 12, fontFamily: 'monospace' }}>data-stack="modal"</code> and inherits the
              page theme. Its surface and tokens resolve to the modal elevation step automatically.
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 20 }}>
              <TokenSwatch varName="--fg-primary"   label="fgPrimary" />
              <TokenSwatch varName="--fg-secondary" label="fgSecondary" />
              <TokenSwatch varName="--fg-accent"    label="fgAccent" />
              <TokenSwatch varName="--fg-success"   label="fgSuccess" />
            </div>
            <button
              onClick={() => setModalOpen(false)}
              style={{ padding: '7px 18px', borderRadius: 7, border: '1px solid var(--fg-accent)', background: 'transparent', color: 'var(--fg-accent)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}
            >
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function GenericPage({ page }: { page: NavPage }) {
  const descriptions: Partial<Record<NavPage, string>> = {
    Dashboard: '',
    Reports: 'Follows the global theme. Token values update automatically when the theme changes.',
    Users: 'Follows the global theme. Token values update automatically when the theme changes.',
    Settings: 'Follows the global theme. Use the theme toggle above to change it.',
  };
  return (
    <>
      <div style={{ marginBottom: 24 }}>
        <TokenizedText token="fgPrimary" as="h1" style={{ fontSize: 22, fontWeight: 700, marginBottom: 6 }}>{page}</TokenizedText>
        <TokenizedText token="fgSecondary" as="p" style={{ fontSize: 13 }}>{descriptions[page]}</TokenizedText>
      </div>
      <StackLayer stack="card" style={panel()}>
        <div style={{ color: 'var(--fg-primary)', fontWeight: 600, fontSize: 13, marginBottom: 12 }}>Tokens in this context</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {(['--fg-primary','--fg-secondary','--fg-tertiary','--fg-accent','--fg-success','--fg-error'].map((v) => (
            <TokenSwatch key={v} varName={v} label={v.replace('--fg-', 'fg').replace(/-([a-z])/g, (_, c) => c.toUpperCase())} />
          )))}
        </div>
      </StackLayer>
    </>
  );
}

// ── Token matrix / combos helpers ────────────────────────────────────────────

const STACK_ORDER = ['root', 'card', 'modal', 'popover', 'tooltip', 'overlay'];

// Returns a light or dark text colour legible on the given surface hex.
function textOn(surfaceHex: string): string {
  const r = parseInt(surfaceHex.slice(1, 3), 16);
  const g = parseInt(surfaceHex.slice(3, 5), 16);
  const b = parseInt(surfaceHex.slice(5, 7), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5 ? '#f8fafc' : '#0f172a';
}

// ── Matrix Page ───────────────────────────────────────────────────────────────

function MatrixPage({ registry }: { registry: TokenRegistry }) {
  const tokenSet = new Set<string>();
  const bgList: string[] = [];
  const stackSet = new Set<string>();

  for (const key of registry.variantMap.keys()) {
    const parts = key.split('__');
    if (parts.length !== 5) continue;
    const [token, fontSize, bg, stack, vision] = parts;
    if (fontSize !== '16px' || vision !== 'default') continue;
    tokenSet.add(token);
    if (!bgList.includes(bg)) bgList.push(bg);
    stackSet.add(stack);
  }

  const tokens = Array.from(tokenSet).sort();
  const stacks = Array.from(stackSet).sort(
    (a, b) => (STACK_ORDER.indexOf(a) + 1 || 99) - (STACK_ORDER.indexOf(b) + 1 || 99),
  );
  const cols = bgList.flatMap(bg => stacks.map(stack => ({ bg, stack })));

  return (
    <>
      <div style={{ marginBottom: 20 }}>
        <TokenizedText token="fgPrimary" as="h1" style={{ fontSize: 22, fontWeight: 700, marginBottom: 4 }}>
          Token Matrix
        </TokenizedText>
        <TokenizedText token="fgSecondary" as="p" style={{ fontSize: 13 }}>
          Every token × context at 16 px · default vision. Colours are read directly from the registry —
          no CSS cascade. Green border = passes AA · red = fails (mid-tone elevated surfaces may be unreachable by design).
        </TokenizedText>
      </div>

      <div style={{ overflowX: 'auto', borderRadius: 10, border: '1px solid rgba(128,128,128,0.12)' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 11 }}>
          <thead>
            <tr>
              <th style={{ padding: '8px 12px', textAlign: 'left', color: 'var(--fg-tertiary)', fontWeight: 500, whiteSpace: 'nowrap', borderBottom: '1px solid rgba(128,128,128,0.1)' }}>
                Token
              </th>
              {cols.map(({ bg, stack }) => {
                // Use registry.backgrounds for exact surface hex — no CSS cascade
                const surfaceHex = registry.backgrounds.get(bg)?.surfaces.get(stack)?.hex;
                const labelColor = surfaceHex ? textOn(surfaceHex) : 'var(--fg-primary)';
                return (
                  <th key={`${bg}__${stack}`} style={{ padding: '4px 4px 8px', minWidth: 96, verticalAlign: 'bottom', borderBottom: '1px solid rgba(128,128,128,0.1)' }}>
                    <div style={{ background: surfaceHex, borderRadius: 6, padding: '5px 8px', border: '1px solid rgba(128,128,128,0.15)', margin: '0 2px' }}>
                      <div style={{ color: labelColor, fontWeight: 600, fontSize: 10 }}>{bg}</div>
                      <div style={{ color: labelColor, fontSize: 9, opacity: 0.7 }}>{stack}</div>
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {tokens.map((token, i) => (
              <tr key={token} style={{ borderBottom: i < tokens.length - 1 ? '1px solid rgba(128,128,128,0.06)' : 'none' }}>
                <td style={{ padding: '4px 12px', whiteSpace: 'nowrap', background: 'rgba(128,128,128,0.03)' }}>
                  <code style={{ color: 'var(--fg-accent)', fontSize: 11 }}>--{token.replace(/([A-Z])/g, (_, c) => `-${c.toLowerCase()}`)}</code>
                </td>
                {cols.map(({ bg, stack }) => {
                  const key = `${token}__16px__${bg}__${stack}__default`;
                  const variant = registry.variantMap.get(key as Parameters<typeof registry.variantMap.get>[0]);
                  // Use registry.backgrounds for the surface hex — bypasses CSS cascade entirely
                  const surfaceHex = registry.backgrounds.get(bg)?.surfaces.get(stack)?.hex;
                  if (!variant || !surfaceHex) return <td key={`${bg}__${stack}`} style={{ padding: 4 }} />;
                  const { hex, compliance: { pass, value } } = variant;
                  return (
                    <td key={`${bg}__${stack}`} style={{ padding: 4 }}>
                      <div style={{
                        background: surfaceHex,
                        borderRadius: 6,
                        padding: '6px 8px',
                        border: `1px solid ${pass ? 'rgba(34,197,94,0.5)' : 'rgba(239,68,68,0.5)'}`,
                        margin: '0 2px',
                      }}>
                        <div style={{ color: hex, fontWeight: 700, fontSize: 15, lineHeight: 1, marginBottom: 2 }}>Aa</div>
                        <div style={{ color: hex, fontSize: 9, fontFamily: 'monospace', marginBottom: 2, opacity: 0.85 }}>{hex}</div>
                        <div style={{ fontSize: 9, fontWeight: 600, fontFamily: 'monospace', color: pass ? '#22c55e' : '#ef4444' }}>
                          {pass ? '✓' : '✗'} {value.toFixed(1)}
                        </div>
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ── Combos Page ───────────────────────────────────────────────────────────────

function CombosPage({ registry }: { registry: TokenRegistry }) {
  const groups = new Map<string, Array<{ token: string; hex: string; value: number; metric: string }>>();

  for (const [key, variant] of registry.variantMap) {
    if (!variant.compliance.pass) continue;
    const parts = key.split('__');
    if (parts.length !== 5) continue;
    const [token, fontSize, bg, stack, vision] = parts;
    if (fontSize !== '16px' || vision !== 'default') continue;
    const groupKey = `${bg}__${stack}`;
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey)!.push({ token, hex: variant.hex, value: variant.compliance.value, metric: variant.compliance.metric });
  }

  const sortedGroups = Array.from(groups.entries()).sort(([a], [b]) => {
    const [aBg, aStack] = a.split('__');
    const [bBg, bStack] = b.split('__');
    if (aBg !== bBg) return aBg.localeCompare(bBg);
    return (STACK_ORDER.indexOf(aStack) + 1 || 99) - (STACK_ORDER.indexOf(bStack) + 1 || 99);
  });

  return (
    <>
      <div style={{ marginBottom: 20 }}>
        <TokenizedText token="fgPrimary" as="h1" style={{ fontSize: 22, fontWeight: 700, marginBottom: 4 }}>
          Accessible Combinations
        </TokenizedText>
        <TokenizedText token="fgSecondary" as="p" style={{ fontSize: 13 }}>
          Every passing token / context at 16 px · default vision. All colours are read directly from the
          registry — correct regardless of the current theme above.
        </TokenizedText>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12 }}>
        {sortedGroups.map(([groupKey, items]) => {
          const [bg, stack] = groupKey.split('__');
          const isRoot = stack === 'root';
          // Surface hex from registry — no CSS cascade dependency
          const surfaceHex = registry.backgrounds.get(bg)?.surfaces.get(stack)?.hex;
          if (!surfaceHex) return null;
          const labelColor = textOn(surfaceHex);
          const borderColor = `${labelColor}18`;
          return (
            <div
              key={groupKey}
              style={{ background: surfaceHex, borderRadius: 12, padding: 16, border: `1px solid ${borderColor}` }}
            >
              {/* Context label */}
              <div style={{ marginBottom: 12, paddingBottom: 10, borderBottom: `1px solid ${borderColor}` }}>
                <code style={{ color: labelColor, fontSize: 10, display: 'block', marginBottom: 2, opacity: 0.6 }}>
                  data-bg="{bg}"{!isRoot ? ` data-stack="${stack}"` : ''}
                </code>
                <span style={{ color: labelColor, fontSize: 10, opacity: 0.5 }}>
                  {items.length} accessible token{items.length !== 1 ? 's' : ''}
                </span>
              </div>

              {/* Token rows — fg colour is the actual resolved hex from the registry */}
              {items.map(({ token, hex, value, metric }) => (
                <div key={token} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 7 }}>
                  <div style={{ width: 8, height: 8, borderRadius: '50%', background: hex, flexShrink: 0, boxShadow: `0 0 0 1px ${labelColor}22` }} />
                  <span style={{ color: hex, fontSize: 13, flex: 1 }}>{token}</span>
                  <div style={{ flexShrink: 0, textAlign: 'right' }}>
                    <div style={{ color: labelColor, fontSize: 9, fontFamily: 'monospace', opacity: 0.5 }}>{hex}</div>
                    <div style={{ color: '#22c55e', fontSize: 9, fontFamily: 'monospace' }}>
                      {metric === 'apca-lc' ? `Lc ${value.toFixed(0)}` : `${value.toFixed(2)}:1`} ✓
                    </div>
                  </div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </>
  );
}

// ── Root ──────────────────────────────────────────────────────────────────────

function Inner({
  registry,
  contrastPreference,
  onContrastPreferenceChange,
  tonePreference,
  resolvedToneMode,
  toneModes,
  onTonePreferenceChange,
}: {
  registry: TokenRegistry;
  contrastPreference: ContrastPreference;
  onContrastPreferenceChange: (p: ContrastPreference) => void;
  tonePreference: string;
  resolvedToneMode: string;
  toneModes: string[];
  onTonePreferenceChange: (next: string) => void;
}) {
  const [theme, setTheme] = useState<ThemeMode>('system');
  const [activePage, setActivePage] = useState<NavPage>('Dashboard');
  const rootBg = useRootBg(theme);

  return (
    <div
      data-bg={rootBg}
      style={{ minHeight: '100vh', background: 'var(--bg-surface)', display: 'flex', flexDirection: 'column', transition: 'background 180ms ease' }}
    >
      {/* Header — inherits root bg context */}
      <header style={{ borderBottom: '1px solid rgba(128,128,128,0.12)', padding: '9px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--bg-surface)', position: 'sticky', top: 0, zIndex: 20, transition: 'background 180ms ease' }}>
        <ThemeToggle theme={theme} onChange={setTheme} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <ContrastToggle preference={contrastPreference} onChange={onContrastPreferenceChange} />
          <ToneToggle
            preference={tonePreference}
            resolvedMode={resolvedToneMode}
            modes={toneModes}
            onChange={onTonePreferenceChange}
          />
          <VisionToggle />
        </div>
      </header>

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        {/* Sidebar — always dark, own data-bg context */}
        <Sidebar activePage={activePage} onNavChange={setActivePage} />

        {/* Content area — inherits root data-bg theme */}
        <div
          style={{ flex: 1, padding: '24px 28px', overflowY: 'auto', background: 'var(--bg-surface)', transition: 'background 180ms ease' }}
        >
          {activePage === 'Dashboard' && <DashboardPage registry={registry} bg={rootBg} />}
          {(activePage === 'Reports' || activePage === 'Users' || activePage === 'Settings') && (
            <GenericPage page={activePage} />
          )}
          {activePage === 'Matrix' && <MatrixPage registry={registry} />}
          {activePage === 'Combos'  && <CombosPage registry={registry} />}
        </div>
      </div>
    </div>
  );
}

export default function App({
  registries,
  toneModes,
}: {
  registries: Record<'AA' | 'AAA', Record<string, TokenRegistry>>;
  toneModes: string[];
}) {
  const systemHighContrast = usePrefersHighContrast();
  const [contrastPreference, setContrastPreference] = useState<ContrastPreference>('auto');
  const [tonePreference, setTonePreference] = useState<string>('auto');
  const solarMix = useSolarMix(tonePreference === 'auto');

  // Auto picks a tone from the solar period.
  // mix ≥ 0.7 → full daylight (gray), 0.3–0.7 → twilight (neutral), < 0.3 → night (stone)
  const autoToneMode =
    solarMix >= 0.7 && toneModes.includes('day')   ? 'day'   :
    solarMix >= 0.3 && toneModes.includes('dusk')  ? 'dusk'  :
    toneModes.includes('night')                    ? 'night' : 'default';
  const resolvedToneMode = tonePreference === 'auto' ? autoToneMode : tonePreference;

  useEffect(() => {
    if (tonePreference !== 'auto' && !toneModes.includes(tonePreference)) {
      setTonePreference('auto');
    }
  }, [tonePreference, toneModes]);

  const effectiveTarget: 'AA' | 'AAA' = contrastPreference === 'auto'
    ? (systemHighContrast ? 'AAA' : 'AA')
    : (contrastPreference === 'aaa' ? 'AAA' : 'AA');
  const registryPool = registries[effectiveTarget];
  const registry = registryPool[resolvedToneMode] ?? registryPool['default'] ?? registryPool[toneModes[0] ?? 'default'];
  const runtimeCss = useMemo(() => generateCSS(registry), [registry]);

  return (
    <TokenProvider registry={registry}>
      <style>{runtimeCss}</style>
      <Inner
        registry={registry}
        contrastPreference={contrastPreference}
        onContrastPreferenceChange={setContrastPreference}
        tonePreference={tonePreference}
        resolvedToneMode={resolvedToneMode}
        toneModes={toneModes}
        onTonePreferenceChange={setTonePreference}
      />
    </TokenProvider>
  );
}

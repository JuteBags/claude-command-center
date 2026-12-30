/** An on/off switch with its label; the whole row is the target. */
export function SwitchRow({ on, onChange, label, hint, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <button type="button" className="switch-row" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
      <span className="grow"><span className="sw-label">{label}</span>{hint ? <span className="faint small">{hint}</span> : null}</span>
      <span className={`switch ${on ? 'on' : ''}`} aria-hidden="true"><span /></span>
    </button>
  );
}

// One choice out of a few (polish: ToggleGroup). Base UI's ToggleGroup gives roving focus with the arrow keys and
// aria-pressed; exactly one item is always on. Items are 44px tall (docs/VISUAL.md floor) and share the row evenly.
import { ToggleGroup } from '@base-ui/react/toggle-group';
import { Toggle } from '@base-ui/react/toggle';
import { cn } from '@/ui/utils';

export function Segmented<T extends string | number>({ value, onChange, options, label, disabled, className, itemClassName }: {
  value: T; onChange: (v: T) => void; options: readonly (readonly [T, React.ReactNode])[]; label: string; disabled?: boolean; className?: string;
  /** For a group that sizes to its content (w-auto): e.g. "flex-none px-3", so each item is as wide as its label. */
  itemClassName?: string;
}) {
  return (
    <ToggleGroup
      value={[String(value)]}
      onValueChange={(v: unknown[]) => {
        if (!v.length) return; // tapping the one that is on keeps it on
        const hit = options.find(([o]) => String(o) === String(v[v.length - 1]));
        if (hit) onChange(hit[0]);
      }}
      aria-label={label}
      disabled={disabled}
      className={cn('flex w-full gap-1 rounded-full bg-black/30 p-1 ring-1 ring-white/[.06]', className)}
    >
      {options.map(([v, l]) => (
        <Toggle key={String(v)} value={String(v)}
          className={cn('h-11 min-w-0 flex-1 rounded-full px-1.5 text-[14px] font-[560] whitespace-nowrap text-muted-foreground transition-[background-color,color,scale] duration-150 ease-ccc outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[.97] disabled:opacity-50 data-pressed:bg-white/12 data-pressed:text-foreground motion-reduce:active:scale-100', itemClassName)}>
          {l}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

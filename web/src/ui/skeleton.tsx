// Loading placeholders (polish: skeletons). Shaped like what is coming, so the screen doesn't jump when it lands.
// A slow pulse, or none under reduced motion. Never a bare "Loading…" line.
import { cn } from '@/ui/utils';

export function Bone({ className }: { className?: string }) {
  return <span aria-hidden className={cn('block animate-pulse rounded-[10px] bg-white/[.07] motion-reduce:animate-none', className)} />;
}

/** A chat thread: a sent message on the right, then two replies. */
export function ChatSkeleton() {
  return (
    <div className="flex flex-col gap-4 px-4 pt-5" aria-busy="true" aria-label="Loading the conversation">
      <Bone className="ml-auto h-14 w-[62%] rounded-[18px]" />
      <div className="flex flex-col gap-2"><Bone className="h-4 w-[82%]" /><Bone className="h-4 w-[64%]" /><Bone className="h-4 w-[40%]" /></div>
      <Bone className="h-12 w-full rounded-[14px]" />
      <div className="flex flex-col gap-2"><Bone className="h-4 w-[74%]" /><Bone className="h-4 w-[52%]" /></div>
    </div>
  );
}

/** A list of rows: files, changes, artifacts. */
export function ListSkeleton({ rows = 5, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div className="flex flex-col gap-1 px-1 pt-2" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-12 items-center gap-3 px-2">
          <Bone className="size-6 shrink-0 rounded-[8px]" />
          <Bone className={cn('h-4', ['w-[58%]', 'w-[42%]', 'w-[70%]', 'w-[35%]', 'w-[50%]'][i % 5])} />
        </div>
      ))}
    </div>
  );
}

/** Monitor's cards, before the first reading. */
export function TilesSkeleton() {
  return (
    <div className="mt-3 grid grid-cols-2 gap-2.5" aria-busy="true" aria-label="Reading the machine">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex flex-col gap-2.5 rounded-[18px] bg-[rgba(30,32,36,.56)] px-4 pt-3.5 pb-4">
          <Bone className="h-3.5 w-16" /><Bone className="h-7 w-20" /><Bone className="h-1.5 w-full rounded-full" />
        </div>
      ))}
    </div>
  );
}

/** A quiet empty state that says what will appear here, and how. */
export function Empty({ title, children, className }: { title: string; children?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center gap-1.5 px-6 py-12 text-center', className)}>
      <p className="m-0 text-[17px] font-[680] text-foreground">{title}</p>
      {children ? <p className="m-0 max-w-[32ch] text-[15px] text-muted-foreground">{children}</p> : null}
    </div>
  );
}

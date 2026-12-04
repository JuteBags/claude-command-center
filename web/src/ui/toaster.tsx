// Toasts (polish: Sonner). store.toast() stays the one way to raise one; this renders them: a frosted pill, swipe to
// dismiss, stacked, announced politely. Phone: at the top, clear of the composer and the decisions in the thumb zone,
// and below the agent header and its tabs, so Back and Chat/Terminal stay tappable while a toast shows.
import { Toaster as Sonner } from 'sonner';

export function Toaster({ desktop }: { desktop: boolean }) {
  return (
    <Sonner
      position={desktop ? 'bottom-center' : 'top-center'}
      offset={desktop ? 24 : { top: 'calc(108px + env(safe-area-inset-top, 0px))' }}
      mobileOffset={{ top: 'calc(108px + env(safe-area-inset-top, 0px))' }}
      visibleToasts={3}
      gap={8}
      theme="dark"
      toastOptions={{
        unstyled: true,
        classNames: {
          toast: 'toast-glass mx-auto flex w-max max-w-[calc(100vw-32px)] items-center gap-2 rounded-full px-4 py-2.5 text-[14px] leading-snug font-[560] text-foreground',
          error: 'toast-error',
          warning: 'toast-warn',
          icon: 'hidden',
        },
      }}
    />
  );
}

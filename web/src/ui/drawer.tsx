// shadcn's Drawer (base-nova, Base UI), trimmed to the bottom sheet CCC uses: swipe down to close, keyboard-aware.
// Changes from upstream: the overlay is a plain scrim with no blur (docs/ui-proposal.md, migration note 6: at most two
// blurred layers, and the sheet itself is the frosted one); nested-drawer stacking and the side directions are dropped.
import * as React from 'react';
import { Drawer as DrawerPrimitive } from '@base-ui/react/drawer';
import { cn } from '@/ui/utils';

function Drawer(props: DrawerPrimitive.Root.Props) {
  return <DrawerPrimitive.Root data-slot="drawer" swipeDirection="down" {...props} />;
}

function DrawerClose(props: DrawerPrimitive.Close.Props) {
  return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />;
}

function DrawerContent({ className, children, ...props }: DrawerPrimitive.Popup.Props) {
  return (
    <DrawerPrimitive.Portal>
      <DrawerPrimitive.VirtualKeyboardProvider>
        <DrawerPrimitive.Backdrop
          data-slot="drawer-overlay"
          className="fixed inset-0 z-50 min-h-dvh bg-black/45 opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity duration-[360ms] ease-[cubic-bezier(.32,.72,0,1)] data-ending-style:opacity-0 data-starting-style:opacity-0 data-swiping:duration-0 motion-reduce:duration-150"
        />
        <DrawerPrimitive.Viewport data-slot="drawer-viewport" className="fixed inset-0 z-50">
          <DrawerPrimitive.Popup
            data-slot="drawer-popup"
            className={cn(
              'sheet-glass fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[calc(100dvh-3rem)] w-full max-w-[560px] flex-col rounded-t-[24px] text-foreground outline-none',
              'transform-[translate3d(0,var(--drawer-swipe-movement-y,0px),0)] transition-transform duration-[360ms] ease-[cubic-bezier(.32,.72,0,1)] will-change-transform',
              'data-starting-style:transform-[translate3d(0,100%,0)] data-ending-style:transform-[translate3d(0,100%,0)] data-ending-style:duration-[calc(var(--drawer-swipe-strength,1)*360ms)] data-swiping:duration-0',
              'motion-reduce:transition-opacity motion-reduce:data-starting-style:transform-none motion-reduce:data-ending-style:transform-none motion-reduce:data-starting-style:opacity-0 motion-reduce:data-ending-style:opacity-0',
              className,
            )}
            {...props}
          >
            <div aria-hidden className="flex shrink-0 justify-center pt-2"><span className="h-[5px] w-10 rounded-full bg-white/25" /></div>
            <DrawerPrimitive.Content data-slot="drawer-content" className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {children}
            </DrawerPrimitive.Content>
          </DrawerPrimitive.Popup>
        </DrawerPrimitive.Viewport>
      </DrawerPrimitive.VirtualKeyboardProvider>
    </DrawerPrimitive.Portal>
  );
}

function DrawerTitle({ className, ...props }: DrawerPrimitive.Title.Props) {
  return <DrawerPrimitive.Title data-slot="drawer-title" className={cn('m-0 text-[20px] font-[680] tracking-[-0.01em] text-foreground', className)} {...props} />;
}

function DrawerDescription({ className, ...props }: DrawerPrimitive.Description.Props) {
  return <DrawerPrimitive.Description data-slot="drawer-description" className={cn('m-0 text-[15px] text-muted-foreground', className)} {...props} />;
}

export { Drawer, DrawerClose, DrawerContent, DrawerTitle, DrawerDescription };
export type DrawerProps = React.ComponentProps<typeof Drawer>;

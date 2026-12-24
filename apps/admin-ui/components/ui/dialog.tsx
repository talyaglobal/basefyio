import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/**
 * Material 3 dialog on Radix: the low surface container (a tonal step above the page), the float
 * shadow (dialogs are overlays), 14px corners from sm up, a title-sized headline and a close
 * button with the state layer. Focus moves in on open and back to the opener on close.
 * Exported so a static specimen (/_md) can render the same surface.
 */
export const dialogSurfaceClass = 'gap-4 border bg-md-surface-container-low p-6 text-md-on-surface shadow-float sm:rounded-lg';
export const dialogTitleClass = 'break-words text-title font-semibold';
export const dialogDescriptionClass = 'break-words text-sm text-md-on-surface-variant';
export const dialogCloseClass =
  'md-state absolute right-2.5 top-2.5 inline-flex h-control-sm w-control-sm items-center justify-center rounded-sm text-md-on-surface-variant ring-offset-background focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none';

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      'fixed inset-0 z-50 bf-scrim data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & { hideClose?: boolean; overlayClassName?: string }
>(({ className, children, hideClose, overlayClassName, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
  const t = useTranslations('common.ui');
  // Radix returns focus only to a <DialogTrigger>; most dialogs here are opened by state, so remember the opener ourselves.
  const opener = React.useRef<HTMLElement | null>(null);
  return (
  <DialogPortal>
    <DialogOverlay className={overlayClassName} />
    <DialogPrimitive.Content
      ref={ref}
      onOpenAutoFocus={(e) => {
        const el = document.activeElement;
        opener.current = el instanceof HTMLElement && el !== document.body ? el : null;
        onOpenAutoFocus?.(e);
      }}
      onCloseAutoFocus={(e) => {
        onCloseAutoFocus?.(e);
        if (!e.defaultPrevented && opener.current?.isConnected) {
          e.preventDefault();
          opener.current.focus();
        }
      }}
      className={cn(
        dialogSurfaceClass,
        'fixed left-[50%] top-[50%] z-50 grid max-h-[calc(100dvh-1rem)] w-full grid-cols-[minmax(0,1fr)] max-w-lg overflow-y-auto translate-x-[-50%] translate-y-[-50%] duration-150 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] ease-md-decelerate',
        className,
      )}
      {...props}
    >
      {children}
      {!hideClose && (
        <DialogPrimitive.Close className={dialogCloseClass}>
          <X className="h-4 w-4" />
          <span className="sr-only">{t('close')}</span>
        </DialogPrimitive.Close>
      )}
    </DialogPrimitive.Content>
  </DialogPortal>
  );
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('flex flex-col space-y-1.5 text-center sm:text-left', className)}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-0 sm:space-x-2', className)}
      {...props}
    />
  );
}

function DialogTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) {
  return (
    <DialogPrimitive.Title
      className={cn(dialogTitleClass, className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <DialogPrimitive.Description
      className={cn(dialogDescriptionClass, className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};

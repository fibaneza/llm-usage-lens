"use client";

import type { LucideIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

import { WriteError } from "./write-parts";

// Design System - "Layout defects on small and medium screens (unit RV1)",
// RV-D7 and the 2a agent decisions: a row action is an icon button that keeps
// the accessible name its text button had, names the action in a native
// `title` and in an `sr-only` span, and sits in a group that never wraps.
// 32px with a fine pointer, 44px below md and on coarse pointers (RV-D3).
const ICON_SIZE = "size-8 px-0 max-md:size-11 pointer-coarse:size-11";

export function ActionGroup({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={cn("flex flex-nowrap items-center gap-1", className)}>
      {children}
    </span>
  );
}

export function IconButton({
  label,
  text,
  icon: Icon,
  className,
  variant = "outline",
  ...props
}: Omit<ComponentProps<typeof Button>, "children" | "size" | "title"> & {
  label: string;
  text: string;
  icon: LucideIcon;
}) {
  return (
    <Button
      type="button"
      variant={variant}
      size="icon"
      aria-label={label}
      title={text}
      className={cn(ICON_SIZE, className)}
      {...props}
    >
      <Icon aria-hidden />
      <span className="sr-only">{text}</span>
    </Button>
  );
}

// Rule 60.30 / WCAG 2.4.3: a dialog lifted out of its row returns focus to the
// control that opened it. `remember` takes the trigger when the dialog opens;
// on close the trigger is focused if it is still connected, else the button of
// the same accessible name in the same panel (the layout switched meanwhile).
export type FocusReturn = {
  remember: (trigger: HTMLElement | null) => void;
  onCloseAutoFocus: (event: Event) => void;
};

export function useFocusReturn(): FocusReturn {
  const saved = useRef<{
    el: HTMLElement;
    label: string | null;
    ancestors: HTMLElement[];
  } | null>(null);
  return useMemo(
    () => ({
      remember(trigger) {
        const ancestors: HTMLElement[] = [];
        for (
          let node = trigger?.parentElement ?? null;
          node;
          node = node.parentElement
        ) {
          ancestors.push(node);
        }
        saved.current = trigger
          ? {
              el: trigger,
              label: trigger.getAttribute("aria-label"),
              ancestors,
            }
          : null;
      },
      onCloseAutoFocus(event) {
        event.preventDefault();
        const trigger = saved.current;
        if (!trigger) return;
        // The nearest ancestor still mounted holds the layout now shown.
        const root = trigger.ancestors.find((node) => node.isConnected);
        const target = trigger.el.isConnected
          ? trigger.el
          : Array.from(root?.querySelectorAll("button") ?? []).find(
              (button) => button.getAttribute("aria-label") === trigger.label,
            );
        target?.focus();
      },
    }),
    [],
  );
}

// A panel that switches between a table and cards wraps both in a RowDialogHost:
// a row action then opens its dialog in the host, above the switch, so a resize
// never unmounts an open dialog (Design System - RV-D7; Rule 60).
type DialogRender = (close: () => void) => ReactNode;
type RowDialogOpen = (render: DialogRender, trigger?: HTMLElement) => void;
const RowDialogContext = createContext<RowDialogOpen | null>(null);
const CloseAutoFocusContext = createContext<
  ((event: Event) => void) | undefined
>(undefined);

export function useRowDialogHost() {
  return useContext(RowDialogContext);
}

// The close handler a dialog passes to its content: the explicit one, else the
// enclosing host's.
export function useCloseAutoFocus(explicit?: (event: Event) => void) {
  const fromHost = useContext(CloseAutoFocusContext);
  return explicit ?? fromHost;
}

export function RowDialogHost({ children }: { children: ReactNode }) {
  const [render, setRender] = useState<DialogRender | null>(null);
  const focus = useFocusReturn();
  const open = useMemo<RowDialogOpen>(
    () => (next, trigger) => {
      focus.remember(
        trigger ??
          (document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null),
      );
      setRender(() => next);
    },
    [focus],
  );
  return (
    <RowDialogContext.Provider value={open}>
      <CloseAutoFocusContext.Provider value={focus.onCloseAutoFocus}>
        {children}
        {render ? render(() => setRender(null)) : null}
      </CloseAutoFocusContext.Provider>
    </RowDialogContext.Provider>
  );
}

// ConfirmAction (write-parts) with an icon trigger.
export function IconConfirmAction(props: ConfirmActionProps) {
  const host = useRowDialogHost();
  if (!host) return <InlineIconConfirmAction {...props} />;
  const { label, text, icon, title, description, disabled, onConfirm } = props;
  return (
    <IconButton
      label={label}
      text={text}
      icon={icon}
      disabled={disabled}
      {...(props.className ? { className: props.className } : {})}
      onClick={(event) =>
        host(
          (close) => (
            <ConfirmDialog
              open
              onOpenChange={(next) => {
                if (!next) close();
              }}
              title={title}
              description={description}
              onConfirm={onConfirm}
            />
          ),
          event.currentTarget,
        )
      }
    />
  );
}

type ConfirmActionProps = {
  label: string;
  text: string;
  icon: LucideIcon;
  title: string;
  description: string;
  disabled: boolean;
  onConfirm: () => void;
  className?: string;
};

// The confirmation of IconConfirmAction without its trigger, controlled by the
// caller: a list keeps one per panel so a table/cards switch never unmounts it.
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  onConfirm,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  onConfirm: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const closeFocus = useCloseAutoFocus(onCloseAutoFocus);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent onCloseAutoFocus={closeFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            Confirm
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function InlineIconConfirmAction({
  label,
  text,
  icon,
  title,
  description,
  disabled,
  onConfirm,
  className,
}: ConfirmActionProps) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <IconButton
          label={label}
          text={text}
          icon={icon}
          disabled={disabled}
          {...(className ? { className } : {})}
        />
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            Confirm
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ActionButton (write-parts) with an icon.
export function IconActionButton({
  label,
  text,
  icon,
  disabled,
  onClick,
}: {
  label: string;
  text: string;
  icon: LucideIcon;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      label={label}
      text={text}
      icon={icon}
      disabled={disabled}
      onClick={onClick}
    />
  );
}

// The form dialog of IconFormDialog without its trigger, controlled by the
// caller: a host renders it above a table/cards switch (RV-D7).
export function RowFormDialog({
  open,
  onOpenChange,
  title,
  submitLabel,
  canSubmit,
  pending,
  error,
  onSubmit,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  submitLabel: string;
  canSubmit: boolean;
  pending: boolean;
  error: string | null;
  onSubmit: () => Promise<boolean>;
  children: ReactNode;
}) {
  const closeFocus = useCloseAutoFocus();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={closeFocus}>
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await onSubmit()) onOpenChange(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="sr-only">{title}</DialogDescription>
          </DialogHeader>
          {children}
          <WriteError message={error} />
          <DialogFooter>
            <Button type="submit" disabled={!canSubmit || pending}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// FormDialog (write-parts) with an icon trigger.
export function IconFormDialog({
  label,
  text,
  icon,
  title,
  submitLabel,
  canSubmit,
  pending,
  error,
  onOpen,
  onSubmit,
  triggerRef,
  children,
}: {
  label: string;
  text: string;
  icon: LucideIcon;
  title: string;
  submitLabel: string;
  canSubmit: boolean;
  pending: boolean;
  error: string | null;
  onOpen?: () => void;
  onSubmit: () => Promise<boolean>;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpen?.();
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <IconButton ref={triggerRef} label={label} text={text} icon={icon} />
      </DialogTrigger>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await onSubmit()) setOpen(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="sr-only">{title}</DialogDescription>
          </DialogHeader>
          {children}
          <WriteError message={error} />
          <DialogFooter>
            <Button type="submit" disabled={!canSubmit || pending}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

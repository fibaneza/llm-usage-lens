"use client";

import type { LucideIcon } from "lucide-react";
import {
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

// ConfirmAction (write-parts) with an icon trigger.
export function IconConfirmAction({
  label,
  text,
  icon,
  title,
  description,
  disabled,
  onConfirm,
  className,
}: {
  label: string;
  text: string;
  icon: LucideIcon;
  title: string;
  description: string;
  disabled: boolean;
  onConfirm: () => void;
  className?: string;
}) {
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

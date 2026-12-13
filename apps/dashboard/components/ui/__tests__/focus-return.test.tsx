import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../sheet";

// Design System - Accessibility audit (unit P5A), T-P5A2 and T-P5A7, WCAG
// 2.4.3 (Focus Order): a Dialog, Sheet or AlertDialog mounted by state (no
// Trigger, so Radix has nothing to return to) gives focus back, on close, to
// the control that was focused when it opened. The shared content does it once
// for every caller; a caller's own onCloseAutoFocus that calls preventDefault
// keeps control (Accessibility audit, F4).
type Kind = {
  name: string;
  shell: (props: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCloseAutoFocus?: (event: Event) => void;
  }) => ReactNode;
};

const KINDS: readonly Kind[] = [
  {
    name: "Dialog",
    shell: ({ open, onOpenChange, onCloseAutoFocus }) => (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Body</DialogDescription>
        </DialogContent>
      </Dialog>
    ),
  },
  {
    name: "Sheet",
    shell: ({ open, onOpenChange, onCloseAutoFocus }) => (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent onCloseAutoFocus={onCloseAutoFocus}>
          <SheetTitle>Title</SheetTitle>
          <SheetDescription>Body</SheetDescription>
        </SheetContent>
      </Sheet>
    ),
  },
  {
    name: "AlertDialog",
    shell: ({ open, onOpenChange, onCloseAutoFocus }) => (
      <AlertDialog open={open} onOpenChange={onOpenChange}>
        <AlertDialogContent
          onCloseAutoFocus={
            onCloseAutoFocus as ComponentProps<
              typeof AlertDialogContent
            >["onCloseAutoFocus"]
          }
        >
          <AlertDialogTitle>Title</AlertDialogTitle>
          <AlertDialogDescription>Body</AlertDialogDescription>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
        </AlertDialogContent>
      </AlertDialog>
    ),
  },
];

function Harness({
  kind,
  onCloseAutoFocus,
  removeOpenerOnClose = false,
}: {
  kind: Kind;
  onCloseAutoFocus?: (event: Event) => void;
  removeOpenerOnClose?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [openerMounted, setOpenerMounted] = useState(true);
  return (
    <>
      {openerMounted ? (
        <button type="button" onClick={() => setOpen(true)}>
          Open it
        </button>
      ) : null}
      <button type="button">Other control</button>
      {kind.shell({
        open,
        onOpenChange: (next) => {
          setOpen(next);
          if (!next && removeOpenerOnClose) setOpenerMounted(false);
        },
        onCloseAutoFocus,
      })}
    </>
  );
}

const popup = () =>
  screen.queryByRole("dialog") ?? screen.queryByRole("alertdialog");

async function openFromKeyboard(user: ReturnType<typeof userEvent.setup>) {
  const opener = screen.getByRole("button", { name: "Open it" });
  opener.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(popup()).toBeInTheDocument());
  return opener;
}

describe.each(KINDS)("$name opened by state", (kind) => {
  it("returns focus to the button that had it when the dialog opened (WCAG 2.4.3)", async () => {
    const user = userEvent.setup();
    render(<Harness kind={kind} />);
    const opener = await openFromKeyboard(user);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(popup()).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("leaves control to a caller's onCloseAutoFocus that calls preventDefault (F4)", async () => {
    const user = userEvent.setup();
    const handler = vi.fn((event: Event) => event.preventDefault());
    render(<Harness kind={kind} onCloseAutoFocus={handler} />);
    const opener = await openFromKeyboard(user);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(opener).not.toHaveFocus();
  });

  it("does not throw when the opener left the DOM before the dialog closed", async () => {
    const user = userEvent.setup();
    render(<Harness kind={kind} removeOpenerOnClose />);
    await openFromKeyboard(user);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(popup()).not.toBeInTheDocument());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(
      screen.queryByRole("button", { name: "Open it" }),
    ).not.toBeInTheDocument();
  });
});

// Design System - Accessibility audit, FU1-D4 (T-FU1-6; WCAG 2.4.3): a dialog
// opened from a control inside a parent dialog returns focus, on close, to that
// control inside the parent; the parent stays open and returns focus to its own
// opener when it closes. Already green on the current shared content (the
// P5A fix covers it); this pins it.
describe.each([
  { name: "Dialog", closeName: "Close", role: "dialog" },
  { name: "AlertDialog", closeName: "Cancel", role: "alertdialog" },
] as const)("a nested $name inside a Dialog (T-FU1-6, FU1-D4)", (nested) => {
  function NestedHarness() {
    const [a, setA] = useState(false);
    const [b, setB] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setA(true)}>
          Open A
        </button>
        <Dialog open={a} onOpenChange={setA}>
          <DialogContent>
            <DialogTitle>Parent</DialogTitle>
            <DialogDescription>Parent body</DialogDescription>
            <button type="button" onClick={() => setB(true)}>
              Open B
            </button>
            {nested.name === "Dialog" ? (
              <Dialog open={b} onOpenChange={setB}>
                <DialogContent>
                  <DialogTitle>Child</DialogTitle>
                  <DialogDescription>Child body</DialogDescription>
                </DialogContent>
              </Dialog>
            ) : (
              <AlertDialog open={b} onOpenChange={setB}>
                <AlertDialogContent>
                  <AlertDialogTitle>Child</AlertDialogTitle>
                  <AlertDialogDescription>Child body</AlertDialogDescription>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </DialogContent>
        </Dialog>
      </>
    );
  }

  async function openBoth(user: ReturnType<typeof userEvent.setup>) {
    const openA = screen.getByRole("button", { name: "Open A" });
    openA.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "Parent" });
    const openB = screen.getByRole("button", { name: "Open B" });
    openB.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole(nested.role, { name: "Child" });
    return { openA, openB };
  }

  it.each(["Escape", "its close control"] as const)(
    "closing B with %s puts focus back on B's opener inside A; A stays open; closing A returns focus to A's opener",
    async (how) => {
      const user = userEvent.setup();
      render(<NestedHarness />);
      const { openA, openB } = await openBoth(user);

      if (how === "Escape") await user.keyboard("{Escape}");
      else {
        await user.click(
          within(screen.getByRole(nested.role, { name: "Child" })).getByRole(
            "button",
            { name: nested.closeName },
          ),
        );
      }

      await waitFor(() =>
        expect(screen.queryByRole(nested.role, { name: "Child" })).toBeNull(),
      );
      await waitFor(() => expect(openB).toHaveFocus());
      expect(
        screen.getByRole("dialog", { name: "Parent" }),
      ).toBeInTheDocument();

      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
      await waitFor(() => expect(openA).toHaveFocus());
    },
  );
});

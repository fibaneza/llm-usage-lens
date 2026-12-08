"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { SearchIcon } from "lucide-react";

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Skeleton } from "@/components/ui/skeleton";
import { Kbd } from "@/components/ui/kbd";
import { withDateRange } from "@/lib/date-range-search-params";
import {
  useCommandMenuData,
  type EntityGroup,
} from "@/components/layout/use-command-menu-data";
import { navGroupsFor, type NavScope } from "@/lib/nav";

const NON_GLOBAL_SCOPE: NavScope = {
  global: false,
  memberTeamId: null,
  teamScopes: new Set<string>(),
  departmentScopes: new Set<string>(),
};

const MAX_SHOWN = 8;
const MIN_USER_CHARS = 2;

// Cmd+K quick-jump menu. The trigger is styled as a search box; the dialog is
// also toggled by a global ⌘K / Ctrl+K listener. v1 is a skeleton search over
// the nav destinations only — real department/team/user/service entries are
// populated in Phase 5 (design-system — CommandMenu; implementation-phases
// Phase 2.2). Pure client UI: no AWS/data imports (Rule 10).
export function CommandMenu({ scope }: { scope?: NavScope }) {
  const router = useRouter();
  // Quick-jumps carry the active global date range too, matching the sidebar
  // links so the filter survives navigation (issue #75).
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  // No scope fails closed to the non-global destinations.
  const effectiveScope = scope ?? NON_GLOBAL_SCOPE;
  const groups = navGroupsFor(effectiveScope);
  const entityGroups = useCommandMenuData(effectiveScope, open);
  const [search, setSearch] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  // WCAG 2.4.3 / T-P5A2: remember what had focus at open, restore it on close.
  function rememberOpener() {
    const active = document.activeElement;
    openerRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null;
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        if (!open) rememberOpener();
        setOpen(!open);
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  function navigate(href: string) {
    setOpen(false);
    router.push(withDateRange(href, searchParams));
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          rememberOpener();
          setOpen(true);
        }}
        aria-label="Search… ⌘K — search pages"
        aria-keyshortcuts="Meta+K Control+K"
        title="Search (⌘K)"
        className="text-muted-foreground border-border bg-background hover:bg-accent focus-visible:ring-focus-ring inline-flex h-9 w-full max-w-56 items-center gap-2 rounded-md border px-3 text-sm transition-colors focus-visible:ring-2 focus-visible:outline-hidden md:max-[1440px]:w-9 md:max-[1440px]:justify-center md:max-[1440px]:px-0"
      >
        <SearchIcon className="size-4 shrink-0" />
        <span className="flex-1 text-left md:max-[1440px]:hidden">Search…</span>
        <Kbd className="md:max-[1440px]:hidden">⌘K</Kbd>
      </button>

      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const opener = openerRef.current;
          const target = opener?.isConnected ? opener : triggerRef.current;
          target?.focus();
        }}
      >
        <CommandInput
          placeholder="Search pages…"
          value={search}
          onValueChange={setSearch}
        />
        <CommandList>
          <CommandEmpty>No results found.</CommandEmpty>
          {groups.map((group) => (
            <CommandGroup key={group.label} heading={group.label}>
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <CommandItem
                    key={item.href}
                    value={item.title}
                    onSelect={() => navigate(item.href)}
                  >
                    <Icon />
                    <span>{item.title}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ))}
          {entityGroups.map((entityGroup) => (
            <EntityCommandGroup
              key={entityGroup.heading}
              group={entityGroup}
              search={search}
              onSelect={navigate}
            />
          ))}
        </CommandList>
      </CommandDialog>
    </>
  );
}

function EntityCommandGroup({
  group,
  search,
  onSelect,
}: {
  group: EntityGroup;
  search: string;
  onSelect: (href: string) => void;
}) {
  const needle = search.trim().toLowerCase();
  // P5C-D4: users are searched from 2 typed characters on.
  if (group.key === "users" && needle.length < MIN_USER_CHARS) return null;

  const lower = group.heading.toLowerCase();
  const matches = group.entries.filter((entry) =>
    entry.name.toLowerCase().includes(needle),
  );
  const shown = matches.slice(0, MAX_SHOWN);
  const hidden = matches.length - shown.length;
  if (group.status === "ready" && matches.length === 0) return null;

  return (
    <CommandGroup heading={group.heading} forceMount={group.status !== "ready"}>
      {group.status === "pending" ? (
        <div
          role="status"
          aria-label={`Loading ${lower}`}
          className="px-2 py-1"
        >
          <Skeleton className="h-6 w-full" />
        </div>
      ) : null}
      {group.status === "error" ? (
        <p className="text-muted-foreground px-2 py-1.5 text-sm">
          {`Could not load ${lower}`}
        </p>
      ) : null}
      {shown.map((entry) => (
        <CommandItem
          key={entry.key}
          value={`${group.key}:${entry.key}:${entry.name}`}
          onSelect={() => onSelect(entry.href)}
        >
          <span>{entry.name}</span>
          <span className="text-muted-foreground ml-auto text-xs">
            {entry.kind}
          </span>
        </CommandItem>
      ))}
      {hidden > 0 ? (
        <p className="text-muted-foreground px-2 py-1.5 text-xs">
          {`${hidden} more: keep typing`}
        </p>
      ) : null}
    </CommandGroup>
  );
}

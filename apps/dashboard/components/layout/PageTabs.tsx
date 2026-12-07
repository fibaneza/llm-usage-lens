"use client";

import type { ReactNode } from "react";

import { useScrollEdgeFade } from "@/hooks/use-scroll-edge-fade";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type PageTabsProps<T extends string> = {
  label: string;
  value: T;
  onValueChange: (value: T) => void;
  items: readonly { value: T; label: string; badge?: ReactNode }[];
  panelId?: string;
  // Keeps the panel in the same place in the tree while the tab list is
  // absent, so the content below does not remount when the list comes or goes.
  hideList?: boolean;
  children: ReactNode;
};

// Design System -- Component Inventory, `PageTabs`: peer views of one object
// over shadcn Tabs. The caller owns the URL state (nuqs), so the param name
// stays in its `lib/*-search-params.ts` module.
export function PageTabs<T extends string>({
  label,
  value,
  onValueChange,
  items,
  panelId,
  hideList = false,
  children,
}: PageTabsProps<T>) {
  const { ref: listRef, moreOffscreen } = useScrollEdgeFade<HTMLDivElement>();

  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        const item = items.find((candidate) => candidate.value === next);
        if (item) onValueChange(item.value);
      }}
      className="gap-3"
    >
      {hideList ? null : (
        <div className="relative">
          <TabsList
            ref={listRef}
            aria-label={label}
            className="h-9 [scrollbar-width:none] flex-nowrap gap-1 overflow-x-auto"
          >
            {items.map((item) => (
              <TabsTrigger
                key={item.value}
                value={item.value}
                {...(panelId ? { "aria-controls": panelId } : {})}
                className="focus-visible:ring-focus-ring focus-visible:ring-offset-background rounded-control max-md:min-h-touch h-9 gap-1.5 py-0 focus-visible:ring-offset-2"
              >
                {item.label}
                {item.badge}
              </TabsTrigger>
            ))}
          </TabsList>
          {moreOffscreen ? (
            // Edge hint that more tabs wait off-screen (Design System - RV-D6,
            // D8); the scroller stays, the fade never takes pointer events.
            <span
              aria-hidden="true"
              data-scroll-fade
              className="from-background pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l to-transparent"
            />
          ) : null}
        </div>
      )}
      <TabsContent
        value={value}
        id={panelId}
        {...(hideList
          ? { role: "presentation", "aria-labelledby": undefined }
          : {})}
      >
        {children}
      </TabsContent>
    </Tabs>
  );
}

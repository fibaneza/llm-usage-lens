import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeScroller } from "@/test/support/scroll-metrics";

import { PageTabs } from "./PageTabs";

// Design System -- Layout, Tabs vs secondary navigation and Component
// Inventory, `PageTabs` (2026-11-16): URL-bound peer-view tabs over shadcn
// Tabs; the caller owns the nuqs state. Behaviour kept from the Ranking tabs
// (design-plan section 2.3): `aria-label` on the list, arrow-key navigation,
// panel id for aria-controls.
type Tab = "departments" | "teams" | "services";

const items = [
  { value: "departments", label: "Departments" },
  { value: "teams", label: "Teams", badge: <span>3</span> },
  { value: "services", label: "Services" },
] satisfies { value: Tab; label: string; badge?: React.ReactNode }[];

function renderTabs(value: Tab = "departments") {
  const onValueChange = vi.fn<(value: Tab) => void>();
  render(
    <PageTabs<Tab>
      label="Ranking by"
      value={value}
      onValueChange={onValueChange}
      items={items}
      panelId="ranking-tabpanel"
    >
      <p>the body</p>
    </PageTabs>,
  );
  return onValueChange;
}

describe("PageTabs", () => {
  it("is a tablist named by label with one tab per item, the value selected", () => {
    renderTabs("teams");

    const list = screen.getByRole("tablist", { name: "Ranking by" });
    expect(list).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    expect(screen.getByRole("tab", { name: /Teams/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Departments" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
  });

  it("renders the badge inside its tab", () => {
    renderTabs();

    expect(screen.getByRole("tab", { name: /Teams/ })).toHaveTextContent("3");
  });

  it("renders one tabpanel with the given id around the children", () => {
    renderTabs();

    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("id", "ranking-tabpanel");
    expect(panel).toHaveTextContent("the body");
  });

  it("reports the value of a clicked tab", async () => {
    const user = userEvent.setup();
    const onValueChange = renderTabs();

    await user.click(screen.getByRole("tab", { name: "Services" }));

    expect(onValueChange).toHaveBeenCalledWith("services");
  });

  it("moves between tabs with the arrow keys", async () => {
    const user = userEvent.setup();
    const onValueChange = renderTabs();

    await user.click(screen.getByRole("tab", { name: "Departments" }));
    onValueChange.mockClear();
    await user.keyboard("{ArrowRight}");

    expect(onValueChange).toHaveBeenCalledWith("teams");
  });

  // Design System -- Tabs: 36px strip, never wraps, scrolls horizontally on
  // narrow screens; focus ring from the focus-ring token.
  it("keeps the strip on one scrollable line with a visible focus ring", () => {
    renderTabs();

    const list = screen.getByRole("tablist", { name: "Ranking by" });
    expect(list).toHaveClass("overflow-x-auto", "flex-nowrap");
    expect(list).not.toHaveClass("flex-wrap");
    expect(
      screen.getByRole("tab", { name: "Departments" }).className,
    ).toContain("focus-visible:ring-focus-ring");
  });
});

// Design System - RV-D6 (unit RV1, D8): the tab row keeps its scroller and
// gains an aria-hidden edge fade (`data-scroll-fade`) while it can scroll
// further; absent when every tab fits. Control Patterns - Tabs.
describe("PageTabs scroll fade hint (RV-D6)", () => {
  const original = {
    scroll: Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollWidth",
    ),
    client: Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    ),
  };
  function setWidths(scrollWidth: number, clientWidth: number) {
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
      configurable: true,
      get: () => scrollWidth,
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => clientWidth,
    });
  }
  afterEach(() => {
    if (original.scroll)
      Object.defineProperty(
        HTMLElement.prototype,
        "scrollWidth",
        original.scroll,
      );
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollWidth");
    if (original.client)
      Object.defineProperty(
        HTMLElement.prototype,
        "clientWidth",
        original.client,
      );
    else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  });

  it("shows an aria-hidden fade element while the row overflows", () => {
    setWidths(500, 300);
    const { container } = render(
      <PageTabs<Tab>
        label="Views"
        value="teams"
        onValueChange={() => undefined}
        items={items}
      >
        <p>body</p>
      </PageTabs>,
    );
    const fade = container.querySelector("[data-scroll-fade]");
    expect(fade).not.toBeNull();
    expect(fade).toHaveAttribute("aria-hidden", "true");
  });

  it("shows no fade when every tab fits", () => {
    setWidths(300, 300);
    const { container } = render(
      <PageTabs<Tab>
        label="Views"
        value="teams"
        onValueChange={() => undefined}
        items={items}
      >
        <p>body</p>
      </PageTabs>,
    );
    expect(container.querySelector("[data-scroll-fade]")).toBeNull();
  });
});

// Design System - RV-D6 (D8): the fade follows the scrolling element itself,
// the tab list (`overflow-x-auto`), not any other element.
describe("PageTabs scroll fade measures the tab list (RV-D6, D8)", () => {
  function renderOverflowing() {
    fakeScroller({
      selector: '[role="tablist"]',
      scrollWidth: 500,
      clientWidth: 300,
    });
    return render(
      <PageTabs<Tab>
        label="Views"
        value="teams"
        onValueChange={() => undefined}
        items={items}
      >
        <p>body</p>
      </PageTabs>,
    );
  }

  it("shows the fade when only the tab list overflows", () => {
    const { container } = renderOverflowing();
    expect(container.querySelector("[data-scroll-fade]")).not.toBeNull();
  });

  it("hides the fade once the list is scrolled to its end, and shows it again on the way back", () => {
    const { container } = renderOverflowing();
    const list = screen.getByRole("tablist", { name: "Views" });

    list.scrollLeft = 200;
    fireEvent.scroll(list);
    expect(container.querySelector("[data-scroll-fade]")).toBeNull();

    list.scrollLeft = 50;
    fireEvent.scroll(list);
    expect(container.querySelector("[data-scroll-fade]")).not.toBeNull();
  });
});

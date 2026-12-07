import { afterEach } from "vitest";

// jsdom has no layout, so a scroller's overflow is faked per element: only an
// element matching `selector` reports the given metrics, every other element
// reports 0. A test that mocks "some element" proves nothing about which one
// the component measures (RV-D6 D8).
type Spec = { selector: string; scrollWidth: number; clientWidth: number };

const KEYS = ["scrollWidth", "clientWidth", "scrollLeft"] as const;
const originals = KEYS.map(
  (k) => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)] as const,
);
const scrollLeft = new WeakMap<Element, number>();

export function fakeScroller(spec: Spec): void {
  const hit = (el: Element) => el.matches(spec.selector);
  Object.defineProperty(Element.prototype, "scrollWidth", {
    configurable: true,
    get(this: Element) {
      return hit(this) ? spec.scrollWidth : 0;
    },
  });
  Object.defineProperty(Element.prototype, "clientWidth", {
    configurable: true,
    get(this: Element) {
      return hit(this) ? spec.clientWidth : 0;
    },
  });
  Object.defineProperty(Element.prototype, "scrollLeft", {
    configurable: true,
    get(this: Element) {
      return scrollLeft.get(this) ?? 0;
    },
    set(this: Element, v: number) {
      scrollLeft.set(this, v);
    },
  });
}

afterEach(() => {
  for (const [k, d] of originals) {
    if (d) Object.defineProperty(Element.prototype, k, d);
    else Reflect.deleteProperty(Element.prototype, k);
  }
});

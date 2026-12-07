"use client";

import { useEffect, useState } from "react";

// Design System - RV-D6, D8: true while the scroller holds content past its
// right edge, so the caller can show an edge fade. `ref` is a callback ref, so
// a scroller that mounts, remounts or changes is re-attached; the fade is
// recomputed on scroll, on resize and when the scroller's children change.
export function useScrollEdgeFade<T extends HTMLElement>(): {
  ref: (node: T | null) => void;
  moreOffscreen: boolean;
} {
  const [scroller, setScroller] = useState<T | null>(null);
  const [moreOffscreen, setMoreOffscreen] = useState(false);

  useEffect(() => {
    if (!scroller) return;
    const update = () =>
      setMoreOffscreen(
        scroller.scrollWidth > scroller.clientWidth &&
          scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1,
      );
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    const resize =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(update);
    resize?.observe(scroller);
    const mutation =
      typeof MutationObserver === "undefined"
        ? undefined
        : new MutationObserver(update);
    mutation?.observe(scroller, { childList: true, subtree: true });
    return () => {
      scroller.removeEventListener("scroll", update);
      resize?.disconnect();
      mutation?.disconnect();
    };
  }, [scroller]);

  return { ref: setScroller, moreOffscreen };
}

import { useEffect, useRef, useState, type DragEvent } from "react";
import { aim, type Drop } from "./places";
import { moved, type Row } from "./tree";
import type { OutlineData, Shelf, Target } from "./types";

/** Where a drop would land: at a row, or at the end of a list below the outline. */
type Landing = Drop | { to: Target; shelf: Shelf };

interface Dragging {
  row: Row;
  landing: Landing | null;
}

/** So near the top or bottom of the window, in pixels, the page scrolls. */
const EDGE = 90;
const FASTEST = 18; // pixels a frame

/** The browser's own drag and drop, for the element that holds all the rows. */
export function useDragging(
  outline: OutlineData | null,
  rows: Row[],
  onDrop: (row: Row, to: Target) => void,
) {
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const pointer = useRef<number | null>(null);
  const active = dragging !== null;

  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      const y = pointer.current;
      if (y === null) return;
      const bottom = window.innerHeight - y;
      const near = Math.min(y, bottom);
      if (near >= EDGE) return;
      const speed = Math.ceil((1 - Math.max(near, 0) / EDGE) * FASTEST);
      window.scrollBy(0, y < bottom ? -speed : speed);
    };
    const over = (event: globalThis.DragEvent) => {
      pointer.current = event.clientY;
    };
    scroll();
    document.addEventListener("dragover", over);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("dragover", over);
      pointer.current = null;
    };
  }, [active]);

  const at = (event: DragEvent): Landing | null => {
    if (dragging === null || outline === null || !(event.target instanceof Element)) return null;
    const element = event.target.closest<HTMLElement>("[data-key]");
    const over = rows.find((row) => row.key === element?.dataset.key);
    if (element !== null && over !== undefined) {
      const { top, height } = element.getBoundingClientRect();
      return aim(outline, rows, dragging.row, over, (event.clientY - top) / height);
    }
    const shelf = event.target.closest<HTMLElement>("[data-shelf]")?.dataset.shelf;
    if (shelf !== "loose" && shelf !== "aside") return null;
    const to = { place: shelf } as const;
    const result = moved(outline, dragging.row.item, to);
    return result === null || result === outline ? null : { to, shelf };
  };
  const show = (landing: Landing | null) => {
    if (dragging !== null && JSON.stringify(landing) !== JSON.stringify(dragging.landing))
      setDragging({ ...dragging, landing });
  };

  return {
    dragged: dragging?.row.key ?? null,
    landing: dragging?.landing ?? null,
    handlers: {
      onDragStart: (event: DragEvent) => {
        const element = (event.target as Element).closest<HTMLElement>("[data-key]");
        const row = rows.find((one) => one.key === element?.dataset.key);
        if (element === null || row === undefined) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", row.title); // Firefox drags nothing without
        event.dataTransfer.setDragImage(element, 16, 24);
        setDragging({ row, landing: null });
      },
      onDragOver: (event: DragEvent) => {
        const landing = at(event);
        show(landing);
        if (landing === null) return; // the browser then shows that it cannot go here
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      },
      onDragLeave: (event: DragEvent) => {
        const { relatedTarget: to, currentTarget: all } = event;
        if (!(to instanceof Node && all.contains(to))) show(null);
      },
      onDrop: (event: DragEvent) => {
        const landing = at(event);
        const row = dragging?.row;
        setDragging(null);
        if (landing === null || row === undefined) return;
        event.preventDefault();
        onDrop(row, landing.to);
      },
      onDragEnd: () => {
        setDragging(null);
      },
    },
  };
}

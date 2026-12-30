/**
 * A caption field that stays while the photo beside it becomes another one. A phone takes its keys
 * away with the field that they are for, and lets no page bring them back without a tap.
 */

import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { Telling } from "../transfer/telling";
import { CaptionField } from "./CaptionField";
import type { Caption } from "./types";

interface Bound {
  photo: number;
  value: Caption;
  onChange: (caption: Caption) => void;
  onEnter: () => void;
  error: string | null;
}

/** What the field holds now. Without a photo it is what was typed for the one to come. */
class Staying extends Telling<Bound | null> {
  /** Typed while one photo was gone and the next one was not here yet. */
  ahead: Caption = [];

  bind(to: Bound): void {
    const { ahead } = this;
    this.tell(to);
    if (ahead.length === 0) return;
    this.ahead = [];
    to.onChange([...to.value, ...ahead]);
  }

  release(photo: number): void {
    if (this.now()?.photo === photo) this.tell(null);
  }

  type(caption: Caption): void {
    this.ahead = caption;
    this.tell(null);
  }
}

export type { Staying };
export const useStaying = () => useState(() => new Staying(null))[0];

/** For the photo that is there: the field is for this one now. */
export function useBound(field: Staying, bound: Bound): void {
  useLayoutEffect(() => {
    field.bind(bound);
  });
  const { photo } = bound;
  useLayoutEffect(
    () => () => {
      field.release(photo);
    },
    [field, photo],
  );
}

export function StayingField({ field, help }: { field: Staying; help: string }) {
  const bound = useSyncExternalStore(field.subscribe, field.now);
  return (
    <CaptionField
      value={bound?.value ?? field.ahead}
      error={bound?.error ?? null}
      help={help}
      onChange={(caption) => {
        const now = field.now();
        if (now === null) field.type(caption);
        else now.onChange(caption);
      }}
      onEnter={() => field.now()?.onEnter()}
    />
  );
}

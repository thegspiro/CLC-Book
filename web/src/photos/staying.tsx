/**
 * The caption field on the way from photo to photo. Each photo has a field of its own, so that
 * nothing of the one before is left in it, such as a word that a phone is still composing. The new
 * one gets the focus while the old one still has it: a phone keeps its keys only then.
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import { flushSync } from "react-dom";
import { Telling } from "../transfer/telling";
import { CaptionField } from "./CaptionField";
import { joined } from "./saving";
import type { Caption } from "./types";

interface Bound {
  value: Caption;
  onChange: (caption: Caption) => void;
  /** To another photo, or to the end. */
  onGo: (to: number | null) => void;
  error: string | null;
}
interface Now {
  /** What the field writes into. Null until the photo is here. */
  bound: Bound | null;
  /** Typed before that. */
  ahead: Caption;
}
type Field = Parameters<NonNullable<ComponentProps<typeof CaptionField>["onMade"]>>[0];

const wordsIn = (caption: Caption) => JSON.stringify(caption);

export class Staying extends Telling<Now> {
  readonly photo: number;
  #field: Field = null;
  /** What it shows is not what is typed, and cannot be written in. */
  #isFixed = false;
  /** The photo is here, and a word that is being composed stands before what it has to follow. */
  #waits: Bound | null = null;

  constructor(photo: number) {
    super({ bound: null, ahead: [] });
    this.photo = photo;
  }

  readonly made = (field: Field): void => {
    this.#field = field;
  };

  fix(isFixed: boolean): void {
    this.#isFixed = isFixed;
  }

  bind(to: Bound, isAtOnce = false): void {
    const { ahead } = this.now();
    if (ahead.length === 0) {
      this.tell({ bound: to, ahead });
      return;
    }
    // A field that is changed around a word would tear it from the keys that compose it.
    if (to.value.length > 0 && !isAtOnce && this.#field?.isComposing()) {
      this.#waits = to;
      return;
    }
    this.#waits = null;
    // In one step, or the next letter would stand before what is put there.
    const value = to.value.length === 0 ? ahead : joined(to.value, ahead);
    this.tell({ bound: { ...to, value }, ahead: [] });
    to.onChange(value);
  }

  release(): void {
    this.#waits = null;
    if (this.now().bound !== null) this.tell({ ...this.now(), bound: null });
  }

  /** Once no word is being composed. */
  readonly settle = (): void => {
    if (this.#waits !== null) this.bind(this.#waits);
  };

  readonly type = (caption: Caption): void => {
    const { bound } = this.now();
    if (bound !== null) bound.onChange(caption);
    else this.tell({ bound, ahead: caption });
    this.settle();
  };

  /** What was typed for it before, and could not be saved. */
  putBack(before: Caption): void {
    const { bound, ahead } = this.now();
    if (before.length > 0 && bound === null) this.tell({ bound, ahead: joined(before, ahead) });
  }

  takeAhead(): Caption {
    const { bound, ahead } = this.now();
    if (ahead.length > 0) this.tell({ bound, ahead: [] });
    return ahead;
  }

  /** Goes on with all that is in the field, also a word that is not done. */
  readonly go = (to: number | null, onAhead: (caption: Caption, to: number | null) => void) => {
    const words = this.#isFixed ? undefined : (this.#field?.read() as unknown as Caption);
    if (this.#waits !== null) {
      if (words !== undefined) this.tell({ bound: null, ahead: words });
      this.bind(this.#waits, true);
    } else if (words !== undefined) {
      const { bound, ahead } = this.now();
      if (wordsIn(words) !== wordsIn(bound?.value ?? ahead)) this.type(words);
    }
    flushSync(() => undefined); // so that the form has it
    const { bound } = this.now();
    if (bound !== null) bound.onGo(to);
    else onAhead(this.takeAhead(), to);
  };
}

/** Another one for each photo. */
export const useStaying = (photo: number) => useMemo(() => new Staying(photo), [photo]);

/** For the photo that is there: the field is for this one now. */
export function useBound(field: Staying, bound: Bound): void {
  useLayoutEffect(() => {
    field.bind(bound);
  });
  useLayoutEffect(
    () => () => {
      field.release();
    },
    [field],
  );
}

interface Props {
  field: Staying;
  help: string;
  onEnter: () => void;
  /** What is shown while it cannot be written in. */
  fixed: Caption | null;
}

export function StayingField(props: Props) {
  const { field } = props;
  const box = useRef<HTMLDivElement>(null);
  const [before, setBefore] = useState(field);
  const isNew = before !== field;
  useLayoutEffect(() => {
    const all = box.current?.querySelectorAll<HTMLElement>("[contenteditable]");
    // Ready to type in from the first, and then at each photo.
    all?.item(all.length - 1).focus({ preventScroll: true });
    setBefore(field); // the old one goes before anything is painted
  }, [field]);
  return (
    <div ref={box} className="captions-field">
      {isNew && <One key={before.photo} {...props} field={before} />}
      <One key={field.photo} {...props} />
    </div>
  );
}

function One({ field, help, onEnter, fixed }: Props) {
  const { bound, ahead } = useSyncExternalStore(field.subscribe, field.now);
  const isFixed = bound === null && fixed !== null;
  const box = useRef<HTMLDivElement>(null);
  const wasFixed = useRef(false);
  useLayoutEffect(() => {
    field.fix(isFixed);
  }, [field, isFixed]);
  useEffect(() => {
    if (wasFixed.current && !isFixed && document.activeElement === document.body)
      box.current?.querySelector<HTMLElement>("[contenteditable]")?.focus({ preventScroll: true });
    wasFixed.current = isFixed;
  }, [isFixed]);
  useEffect(() => {
    const element = box.current;
    // The field itself reads the end of a word first.
    const look = () => setTimeout(field.settle, 50);
    element?.addEventListener("compositionend", look);
    return () => {
      element?.removeEventListener("compositionend", look);
    };
  }, [field]);
  return (
    <div ref={box}>
      <CaptionField
        value={isFixed ? joined(fixed, ahead) : (bound?.value ?? ahead)}
        error={bound?.error ?? null}
        help={help}
        isFixed={isFixed}
        onChange={field.type}
        onEnter={onEnter}
        onMade={field.made}
      />
    </div>
  );
}

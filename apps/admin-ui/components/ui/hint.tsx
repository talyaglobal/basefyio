import * as React from 'react';

/**
 * A short explanation shown under a control on hover and on keyboard focus. Unlike the `title`
 * attribute it appears at once and is visible to keyboard users.
 */
export function Hint({ text, children }: { text: string; children: React.ReactElement<{ 'aria-describedby'?: string }> }) {
  const id = React.useId();
  return (
    <span className="group relative inline-flex">
      {React.cloneElement(children, { 'aria-describedby': id })}
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none invisible absolute left-1/2 top-full z-50 mt-1.5 w-max max-w-[16rem] -translate-x-1/2 rounded-sm border bg-popover px-2 py-1 text-center text-caption font-normal text-popover-foreground opacity-0 shadow-float group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

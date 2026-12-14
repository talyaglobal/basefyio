import type { ElementType, HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

/**
 * Width of a column of content, centred, with the 24px page gutter.
 * - site:  72rem (1152px), marketing pages.
 * - prose: 45rem (720px), docs text; with 16px prose this is about 68 characters a line.
 * - wide:  90rem (1440px), reference pages that set two things side by side.
 */
export type ContainerSize = "site" | "prose" | "wide";

const WIDTH: Record<ContainerSize, string> = {
  site: "max-w-6xl",
  prose: "max-w-[45rem]",
  wide: "max-w-[90rem]",
};

export interface ContainerProps extends HTMLAttributes<HTMLElement> {
  size?: ContainerSize;
  as?: ElementType;
  children: ReactNode;
}

export function Container({ size = "site", as: Tag = "div", className, children, ...rest }: ContainerProps) {
  return (
    <Tag className={cx("mx-auto w-full px-6", WIDTH[size], className)} {...rest}>
      {children}
    </Tag>
  );
}

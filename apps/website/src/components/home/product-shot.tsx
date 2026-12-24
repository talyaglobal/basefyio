import { useLocale } from "next-intl";
import { getShot, type ShotName } from "@/lib/shots";
import { cx } from "@/ui/cx";

/**
 * A dashboard screenshot in the theme the visitor reads the site in: the light file under the
 * light theme, the dark file under the dark one. Both are lazy, so the hidden one is never
 * fetched. The capture is the one in the page's language where there is one. No browser chrome, no tilt: the Window around it is the frame.
 */
export function ProductShot({ name, alt, className }: { name: ShotName; alt: string; className?: string }) {
  const shot = getShot(name, useLocale());
  const img = "block h-auto w-full";
  return (
    <div className={cx("overflow-hidden", className)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- static, pre-sized files; the optimizer is off */}
      <img
        src={shot.light.src}
        width={shot.light.width}
        height={shot.light.height}
        alt={alt}
        loading="lazy"
        decoding="async"
        sizes="(min-width: 1152px) 1104px, 100vw"
        className={cx(img, "dark:hidden")}
      />
      {/* eslint-disable-next-line @next/next/no-img-element -- as above */}
      <img
        src={shot.dark.src}
        width={shot.dark.width}
        height={shot.dark.height}
        alt={alt}
        loading="lazy"
        decoding="async"
        sizes="(min-width: 1152px) 1104px, 100vw"
        className={cx(img, "hidden dark:block")}
      />
    </div>
  );
}

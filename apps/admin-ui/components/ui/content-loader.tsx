// A spinner centered in the area it fills (the page content), never in the corner of a shrunken box.
export function ContentLoader({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" aria-label={label} className="flex min-h-[50vh] w-full flex-1 items-center justify-center">
      <div className="h-7 w-7 animate-spin rounded-full border-[3px] border-brand-border border-t-primary" />
    </div>
  );
}

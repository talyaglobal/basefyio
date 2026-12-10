import Link from 'next/link';
import { alertProjectHref, alertProjects } from '@/lib/alert-projects';

/** Links to the projects an alert names; renders nothing when it names none. */
export function AlertProjectLinks({ metadata, className }: { metadata: unknown; className?: string }) {
  const projects = alertProjects(metadata);
  if (projects.length === 0) return null;
  return (
    <div className={className ?? 'mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm'}>
      {projects.map((p) => (
        <Link key={p.id} href={alertProjectHref(p.id)} className="font-medium text-primary underline underline-offset-2">
          {p.label}
        </Link>
      ))}
    </div>
  );
}

import * as React from 'react';
import { cn } from '@/lib/utils';

/** DataTable: bordered, horizontally scrollable table with an sr-only caption. Rows and cells are plain thead/tbody markup. */
export function DataTable({ caption, className, children }: { caption: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn('relative overflow-x-auto rounded-lg border', className)}>
      {/* The table scrolls sideways, so a head never breaks: Japanese would stand one character per line. */}
      <table className="w-full text-left text-sm [&_th]:whitespace-nowrap">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

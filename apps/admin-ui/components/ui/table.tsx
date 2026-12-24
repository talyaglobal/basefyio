import * as React from 'react';
import { cn } from '@/lib/utils';

/** DataTable: bordered, horizontally scrollable table with an sr-only caption. Rows and cells are plain thead/tbody markup. */
export function DataTable({ caption, className, children }: { caption: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn('relative overflow-x-auto rounded-lg border', className)}>
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

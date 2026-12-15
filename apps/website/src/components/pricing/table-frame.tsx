import type { ReactNode } from "react";
import { TableSurface } from "@/components/page/parts";
import { Table } from "@/ui/table";
import type { Source } from "@/ui/source-line";

/**
 * The pricing tables' frame: the `Table` primitive inside a rounded, bordered surface with a soft
 * shadow. The caption is read aloud (the heading above says it already); wide tables scroll
 * sideways inside the primitive's focusable region.
 */
export function TableFrame({
  caption,
  source,
  sourceDate,
  minWidth = "min-w-[28rem]",
  children,
}: {
  caption: string;
  source?: Source;
  sourceDate?: string;
  minWidth?: string;
  children: ReactNode;
}) {
  return (
    <TableSurface>
      <Table
        caption={caption}
        density="default"
        source={source}
        sourceDate={sourceDate}
        className={`${minWidth} [&>caption]:sr-only`}
      >
        {children}
      </Table>
    </TableSurface>
  );
}

# DataTable (TanStack Table + shadcn Table)

Not shipped as code. It depends on your query layer, so build it with `@tanstack/react-table` and `components/ui/table`. Behavior to match the prototype:

- **Frame:** `rounded-lg border bg-card overflow-hidden`. The scroll container gets `overflow-auto` and a fixed max height.
- **Header:**
  - Sticky `th` with `top-0 bg-muted`, 36px high, `text-caption font-medium text-muted-foreground`.
  - Sortable columns put a `<button>` inside the `th`, with `aria-sort` set to ascending / descending / none.
  - The inactive sort icon shows at 45–50% opacity.
- **Sticky columns:** the checkbox column and the first data column use `sticky left-0` plus a solid bg. On selected rows, layer `linear-gradient(primary/7)` over `bg-card` so content doesn't show through.
- **Row heights:** comfortable 36px, dense 28px, and 44px when a cell has two lines.
- **Row states:**
  - hover `bg-accent/60`
  - selected `bg-primary/7`
  - active cell: inset `outline-2 outline-ring/55`
  - editing cell: `outline-ring` with an absolutely positioned input over the cell
- **Selection:** the header checkbox cycles none → all, and shows a mixed state for a partial selection. When rows are selected, the right side of the toolbar shows "N selected" and the bulk actions.
- **Row actions:** last column, a 32px icon button with `aria-label="Actions for {row}"` that opens a DropdownMenu.
- **Wide DB rows:** set a minimum column width per Postgres type: int8 90, uuid 170, text 220, enum 150, numeric 110, bool 90, jsonb 220, timestamptz 210. The table scrolls horizontally, and column type names are never truncated.
- **Cell rendering:**
  - NULL: italic muted "NULL"
  - enum: `bg-muted rounded-xs font-mono text-mono-xs` tag
  - numeric: right-aligned and mono
  - jsonb and timestamps: mono, truncated with the full value in `title`
- **Keyboard:** `role="grid"` with a single tab stop.
  - ↑↓←→ move the active cell; Home and End jump to the first and last column.
  - Enter edits the cell; on the id column it opens the row Sheet.
  - Space toggles the row's selection. Esc closes the editor or Sheet.
  - Closing the Sheet returns focus to the grid.
- **Pagination footer:** "Rows a–b of n", page-size select (25 / 50 / 100) and prev / next buttons (disabled at the ends). Use cursor pagination for tables over 10k rows.
- **States:**
  - loading: 8 skeleton rows
  - empty: EmptyState ("No rows yet. Insert a row, import a CSV or run SQL")
  - error: a danger Alert with Retry above the frame

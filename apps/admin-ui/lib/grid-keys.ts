export interface CellPos {
  row: number;
  col: number;
}

/** Keep a remembered cell inside a grid that may have shrunk since. */
export function clampCell(pos: CellPos, rows: number, cols: number): CellPos {
  const clamp = (v: number, size: number) => Math.max(0, Math.min(v, size - 1));
  return { row: clamp(pos.row, rows), col: clamp(pos.col, cols) };
}

/**
 * Where a navigation key moves from a cell: arrows by one, Home/End to the ends
 * of the row (with Ctrl or Cmd, of the grid). null when the key is not ours.
 */
export function nextCell(key: string, pos: CellPos, rows: number, cols: number, jump = false): CellPos | null {
  const move = (row: number, col: number) => clampCell({ row, col }, rows, cols);
  switch (key) {
    case 'ArrowUp':
      return move(pos.row - 1, pos.col);
    case 'ArrowDown':
      return move(pos.row + 1, pos.col);
    case 'ArrowLeft':
      return move(pos.row, pos.col - 1);
    case 'ArrowRight':
      return move(pos.row, pos.col + 1);
    case 'Home':
      return move(jump ? 0 : pos.row, 0);
    case 'End':
      return move(jump ? rows - 1 : pos.row, cols - 1);
    default:
      return null;
  }
}

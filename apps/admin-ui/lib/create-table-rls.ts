/**
 * Row-level security choice of the Create table dialog.
 *
 * A project whose Settings → Data access turns RLS on for new tables enables it in the database
 * itself, so the dialog shows the switch on and locked. Otherwise the switch is the user's choice
 * and the dialog enables RLS right after the table exists.
 */
export interface CreateTableRlsState {
  /** The switch as shown. */
  checked: boolean;
  /** The project already enables RLS on every new table; the switch cannot change it. */
  locked: boolean;
}

export function createTableRlsState(projectAutoRls: boolean | undefined, wanted: boolean): CreateTableRlsState {
  if (projectAutoRls === true) return { checked: true, locked: true };
  return { checked: wanted, locked: false };
}

/** True when the dialog itself must switch RLS on after creating the table. */
export function mustEnableRlsAfterCreate(projectAutoRls: boolean | undefined, wanted: boolean): boolean {
  return projectAutoRls !== true && wanted;
}

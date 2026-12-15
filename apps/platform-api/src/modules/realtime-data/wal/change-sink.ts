import type { Lsn, RelationColumn, TupleValue } from './pgoutput-parser';

/**
 * What the decoder hands to its sinks: one committed transaction, in commit order (plan 2.1).
 * A sink must finish (or decide to drop) a transaction before its LSN is acknowledged.
 */

export interface RelationInfo {
  relationId: number;
  schema: string;
  name: string;
  /** 'd' default (primary key), 'n' nothing, 'f' full, 'i' index. */
  replicaIdentity: string;
  columns: RelationColumn[];
}

export type RawChange =
  | { op: 'insert'; relation: RelationInfo; new: TupleValue[] }
  | { op: 'update'; relation: RelationInfo; oldKind?: 'K' | 'O'; old?: TupleValue[]; new: TupleValue[] }
  | { op: 'delete'; relation: RelationInfo; oldKind: 'K' | 'O'; old: TupleValue[] }
  | { op: 'truncate'; relations: RelationInfo[] };

export interface CommittedTransaction {
  projectId: string;
  xid: number;
  commitLsn: Lsn;
  /** Position to acknowledge once every sink is done with this transaction. */
  endLsn: Lsn;
  commitTime: Date;
  changes: RawChange[];
  /** Changes the stream did not keep (per-transaction cap), by `schema.table`. */
  dropped?: Record<string, number>;
}

export interface ChangeSink {
  readonly name: string;
  /** Handle one committed transaction. Throwing stops the stream without acknowledging the LSN. */
  handle(tx: CommittedTransaction): Promise<void>;
  /** The stream started without a resume point, or lost one: changes may have been missed. */
  gap?(projectId: string, reason: string): Promise<void> | void;
}

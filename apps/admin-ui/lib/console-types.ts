/** Shapes returned by the root console API (`/admin/console/*`). */

import type { CostLineKey, CostLineUnit, TextCode, TextCodes } from './types';

export interface ConsolePlanRef {
  name: string;
  displayName: string;
  priceMonthlyUsd: number;
  status: string;
}

export interface ConsoleTopProject {
  id: string;
  name: string;
  teamName: string;
  projectedRawUsd: number;
  projectedPricedUsd: number;
  dbSizeBytes: number;
  storageBytes: number;
}

export type StorageCategory = 'project' | 'deleted_project' | 'backups' | 'platform' | 'orphan';

export interface ConsoleStorageSummary {
  measuredAt: string | null;
  bucketCount: number;
  objectCount: number;
  totalBytes: number;
  byCategory: Record<StorageCategory, number>;
}

export interface ConsolePlanTeam {
  id: string;
  name: string;
  slug: string;
  ownerEmail: string | null;
  status: string;
  projects: number;
  members: number;
  createdAt: string;
  subscribedAt: string;
  currentPeriodEnd: string | null;
  /** Our raw cost for the team's projects, projected to month end. */
  projectedRawUsd: number;
  footprintBytes: number;
}

export interface ConsolePlanMix {
  name: string;
  displayName: string;
  priceMonthlyUsd: number;
  teams: number;
  paying: number;
  teamList: ConsolePlanTeam[];
}

export interface ConsoleOverview {
  generatedAt: string;
  period: { start: string; end: string; elapsedFraction: number; daysLeft: number };
  /** Customer KPIs cover customer teams only. */
  scope?: 'customer teams only';
  /** Organizations marked internal: left out of every customer figure, counted here. */
  internal?: { teams: number; projects: number; payingSubscriptions: number };
  counts: {
    users: number;
    usersLast30d: number;
    activeUsersLast30d: number;
    teams: number;
    payingTeams: number;
    pastDueTeams: number;
    /** Real projects only (preview branches left out). `permanentlyDeleted` is counted from deletion records (#190). */
    projects: { active: number; paused: number; deactivated: number; deleted: number; permanentlyDeleted?: number };
  };
  money: {
    /** Contracted MRR: plan list price of every paying subscription, not what was collected. */
    mrrUsd: number;
    /** The part of mrrUsd on PAST_DUE subscriptions. */
    pastDueMrrUsd?: number;
    actualMonthlyBillUsd: number;
    allocatedRawUsd: number;
    allocatedPricedUsd: number;
    marginVsBillUsd: number;
    recoveryRatio: number;
    markup: number;
  };
  footprint: {
    dbBytes: number;
    projectStorageBytes: number;
    apiRequestsMonth: number;
    bandwidthMonthBytes: number;
    storage: ConsoleStorageSummary;
  };
  plans: ConsolePlanMix[];
  months: Array<{ month: string; signups: number; projects: number }>;
  topByCost: ConsoleTopProject[];
  topByFootprint: ConsoleTopProject[];
  storagePending: boolean;
  disk: { filesystems: ConsoleFilesystem[] };
}

// ── Server disk ──────────────────────────────────────────

export interface ConsoleFilesystem {
  key: 'data' | 'system';
  label: string;
  mount: string | null;
  available: boolean;
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usedPercent: number;
  warnPercent: number;
  criticalPercent: number;
  note: string;
}

export interface ConsoleDiskItem {
  key: string;
  label: string;
  bytes: number | null;
  hint: string;
  measuredAt: string | null;
  /** `objects`: measured in the object store, not necessarily on this volume (#305). */
  store?: 'volume' | 'objects';
}

export interface ConsoleDisk {
  generatedAt: string;
  filesystems: ConsoleFilesystem[];
  breakdown: {
    items: ConsoleDiskItem[];
    accountedBytes: number;
    unaccountedBytes: number | null;
    measuredAt: string | null;
    pending: boolean;
    /** Absent on older servers. */
    objectStore?: { bytes: number; onVolume: boolean; driver: string };
  };
  docker: { rootDir: string | null; volumes: number; dedicatedDbVolumes: number } | null;
  guard: { warnPercent: number; criticalPercent: number; schedule: string };
  /** Codes of the English lines in this answer; absent on older servers. */
  textCodes?: TextCodes;
}

export interface ConsoleProjectRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  databaseType: string;
  importSource: string;
  createdAt: string;
  team: { id: string; name: string; slug: string };
  owner: { id: string; email: string; name: string | null } | null;
  plan: ConsolePlanRef | null;
  dbSizeBytes: number;
  storageBytes: number;
  storageMeasuredAt: string | null;
  bucketCount: number | null;
  apiRequests: number;
  bandwidthBytes: number;
  cost: {
    computeTier: string;
    rawUsd: number;
    pricedUsd: number;
    projectedRawUsd: number;
    projectedPricedUsd: number;
  } | null;
}

export interface ConsoleProjectList {
  generatedAt: string;
  storageMeasuredAt: string | null;
  projects: ConsoleProjectRow[];
}

export interface ConsoleCostLine {
  key: CostLineKey;
  label: string;
  /** Absent on older servers. */
  quantity?: number;
  unit?: CostLineUnit;
  detail: string;
  rawUsd: number;
  pricedUsd: number;
  projectedRawUsd: number;
  projectedPricedUsd: number;
}

export interface ConsoleProjectDetail {
  generatedAt: string;
  project: {
    id: string;
    /** Display name; a trashed row's internal "_deleted" suffix is stripped. */
    name: string;
    internalName?: string;
    slug: string;
    description: string | null;
    status: string;
    databaseType: string;
    importSource: string;
    dbName: string;
    createdAt: string;
    deletedAt: string | null;
    deactivatedAt: string | null;
  };
  team: {
    id: string;
    name: string;
    slug: string;
    createdAt: string;
    projectCount: number;
    plan: (ConsolePlanRef & { currentPeriodEnd: string | null }) | null;
    members: Array<{ role: string; id: string; email: string; name: string | null }>;
  };
  infrastructure: {
    pgContainerName: string | null;
    pgMemoryMb: number;
    pgCpuMillis: number;
    status: string;
    provisionedAt: string | null;
  } | null;
  cost: {
    computeTier: string;
    activeHours: number;
    apiRequests: number;
    bandwidthBytes: number;
    lines: ConsoleCostLine[];
    rawUsd: number;
    pricedUsd: number;
    projectedRawUsd: number;
    projectedPricedUsd: number;
  } | null;
  storage: {
    measuredAt: string | null;
    live: boolean;
    totalBytes: number;
    objectCount: number;
    buckets: Array<{
      bucket: string;
      name: string;
      sizeBytes: number;
      objectCount: number;
      createdAt: string;
      public?: boolean;
    }>;
  };
  database: {
    sizeBytes: number | null;
    measuredAt: string | null;
    tables: Array<{
      schema: string;
      name: string;
      totalBytes: number;
      tableBytes: number;
      indexBytes: number;
      estimatedRows: number;
    }>;
    tablesError: string | null;
  };
  history: Array<{
    periodStart: string;
    apiRequests: number;
    bandwidthBytes: number;
    storageBytes: number;
    dbSizeBytes: number;
  }>;
  /** Latest activity log entries; also present for a project in the trash. */
  activity?: Array<{
    id: string;
    kind: string;
    title: string;
    titleCode?: TextCode;
    detail: string | null;
    detailCode?: TextCode;
    actorUserId: string | null;
    actorName: string | null;
    createdAt: string;
  }>;
}

export interface ConsoleStorage {
  measuredAt: string | null;
  refreshing: boolean;
  summary: ConsoleStorageSummary;
  buckets: Array<{
    bucket: string;
    projectId: string | null;
    sizeBytes: number;
    objectCount: number;
    createdAt: string;
    category: StorageCategory;
    project: { id: string; name: string; slug: string; status: string; teamName: string } | null;
  }>;
}

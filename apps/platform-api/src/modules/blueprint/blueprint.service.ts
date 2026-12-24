import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CollectionService } from '../projects/collection.service';
import { InferredType, castValue, detectValueFormat, sanitizeColumnName } from '../data-import/lib/type-inferrer';
import {
  RESERVED_COLUMNS,
  buildApplicationModel,
  buildBusinessModel,
  buildDataModel,
  carryOverKeys,
  detectDomain,
  linkColumnType,
  linkTypesFit,
} from './blueprint-builder';
import {
  AnalyzeBlueprintInput,
  ApplicationModel,
  BlueprintSheet,
  DataModel,
  DataModelRelation,
  DataModelTable,
  UpdateBlueprintInput,
} from './blueprint.types';
import { SYSTEM_KEY, TableLink } from '../projects/relational-ddl';
import { diffDataModels } from '../migrations/migration-diff';
import { coded } from '../../common/errors/coded';

/** Map inferred logical types to Postgres column types. */
const PG_TYPE: Record<InferredType, string> = {
  boolean: 'BOOLEAN',
  integer: 'INTEGER',
  bigint: 'BIGINT',
  numeric: 'NUMERIC',
  uuid: 'UUID',
  date: 'DATE',
  timestamptz: 'TIMESTAMPTZ',
  jsonb: 'JSONB',
  text: 'TEXT',
};

const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;

/** Every link must join two existing columns of matching types; a column holds one link at most. */
function sanitizeRelations(input: unknown, tables: DataModelTable[]): DataModelRelation[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new BadRequestException('relations must be a list');
  const taken = new Set<string>();
  return input.map((r) => {
    const link: DataModelRelation = {
      fromTable: String(r?.fromTable ?? ''),
      fromColumn: String(r?.fromColumn ?? ''),
      toTable: String(r?.toTable ?? ''),
      toColumn: String(r?.toColumn ?? ''),
    };
    const from = `${link.fromTable}.${link.fromColumn}`;
    const to = `${link.toTable}.${link.toColumn}`;
    const fromTable = tables.find((t) => t.name === link.fromTable);
    const fromType = fromTable?.columns.find((c) => c.name === link.fromColumn)?.type;
    const toType = linkColumnType(tables.find((t) => t.name === link.toTable), link.toColumn);
    if (!fromType) throw new BadRequestException(coded('BLUEPRINT_LINK_COLUMN_MISSING', `Link ${from} -> ${to}: there is no column "${from}"`, { from, to, column: from }));
    if (!toType) throw new BadRequestException(coded('BLUEPRINT_LINK_COLUMN_MISSING', `Link ${from} -> ${to}: there is no column "${to}"`, { from, to, column: to }));
    if (from === to) throw new BadRequestException(coded('BLUEPRINT_LINK_TO_ITSELF', `"${from}" cannot link to itself`, { column: from }));
    if (!linkTypesFit(fromType, toType)) {
      throw new BadRequestException(coded('BLUEPRINT_LINK_TYPES_DIFFER', `Link ${from} -> ${to}: the types do not match (${fromType} and ${toType})`, { from, to, fromType, toType }));
    }
    if (taken.has(from)) throw new BadRequestException(coded('BLUEPRINT_LINK_DUPLICATE', `"${from}" has more than one link`, { column: from }));
    taken.add(from);
    return link;
  });
}

/** Validate an edited data model (names are SQL identifiers later) and drop any unknown fields. */
export function sanitizeDataModel(input: unknown): DataModel {
  const tablesIn = (input as DataModel | undefined)?.tables;
  if (!Array.isArray(tablesIn) || tablesIn.length === 0) {
    throw new BadRequestException(coded('BLUEPRINT_NEEDS_TABLE', 'dataModel needs at least one table'));
  }
  const tableNames = new Set<string>();
  const tables = tablesIn.map((t) => {
    const tname = String(t?.name ?? '');
    if (!IDENT_RE.test(tname)) {
      throw new BadRequestException(coded('BLUEPRINT_TABLE_NAME_INVALID', `Invalid table name "${tname}": use lowercase letters, digits and underscores`, { table: tname }));
    }
    if (tableNames.has(tname)) throw new BadRequestException(coded('BLUEPRINT_TABLE_DUPLICATE', `Duplicate table name "${tname}"`, { table: tname }));
    tableNames.add(tname);
    if (!Array.isArray(t.columns) || t.columns.length === 0) {
      throw new BadRequestException(coded('BLUEPRINT_TABLE_WITHOUT_COLUMNS', `Table "${tname}" needs at least one column`, { table: tname }));
    }
    // `id` without a column of that name is the generated key, the same as no choice at all.
    const wanted = t.primaryKey ? String(t.primaryKey) : undefined;
    const primaryKey =
      wanted === SYSTEM_KEY && !t.columns.some((c) => c?.name === SYSTEM_KEY) ? undefined : wanted;
    const colNames = new Set<string>();
    const columns = t.columns.map((c) => {
      const cname = String(c?.name ?? '');
      if (!IDENT_RE.test(cname)) {
        throw new BadRequestException(coded('BLUEPRINT_COLUMN_NAME_INVALID', `Invalid column name "${cname}" in "${tname}": use lowercase letters, digits and underscores`, { column: cname, table: tname }));
      }
      if (RESERVED_COLUMNS.has(cname) && !(cname === SYSTEM_KEY && primaryKey)) {
        throw new BadRequestException(coded('BLUEPRINT_COLUMN_RESERVED', `Column "${cname}" in "${tname}" is added automatically; pick another name`, { column: cname, table: tname }));
      }
      if (colNames.has(cname)) throw new BadRequestException(coded('BLUEPRINT_COLUMN_DUPLICATE', `Duplicate column "${cname}" in "${tname}"`, { column: cname, table: tname }));
      colNames.add(cname);
      if (!Object.prototype.hasOwnProperty.call(PG_TYPE, c.type)) {
        throw new BadRequestException(coded('BLUEPRINT_TYPE_UNKNOWN', `Unknown type "${String(c.type)}" for "${tname}.${cname}"`, { type: String(c.type), table: tname, column: cname }));
      }
      return {
        name: cname,
        originalName: String(c.originalName ?? cname),
        type: c.type,
        nullable: c.nullable !== false && cname !== primaryKey,
        sampleValues: Array.isArray(c.sampleValues) ? c.sampleValues.slice(0, 5).map(String) : [],
      };
    });
    if (primaryKey) {
      const key = columns.find((c) => c.name === primaryKey);
      if (!key) throw new BadRequestException(coded('BLUEPRINT_PRIMARY_KEY_NOT_A_COLUMN', `Primary key "${primaryKey}" is not a column of "${tname}"`, { column: primaryKey, table: tname }));
      if (key.type === 'jsonb') {
        throw new BadRequestException(coded('BLUEPRINT_PRIMARY_KEY_JSONB', `"${tname}.${primaryKey}" is jsonb and cannot be the primary key`, { table: tname, column: primaryKey }));
      }
    }
    return { name: tname, label: String(t.label || tname), columns, ...(primaryKey ? { primaryKey } : {}) };
  });
  const relations = sanitizeRelations((input as DataModel).relations, tables);
  const warnings = (input as DataModel).warnings;
  return {
    tables,
    ...(relations.length ? { relations } : {}),
    ...(Array.isArray(warnings) ? { warnings: warnings.map(String) } : {}),
  };
}

/** "orders: 20000 of 25000 row(s) imported, 5000 not imported" for the notes after Generate. */
export function importSummary(table: string, imported: number, total: number): string {
  const left = Math.max(0, total - imported);
  return left > 0
    ? `${table}: ${imported} of ${total} row(s) imported, ${left} not imported`
    : `${table}: ${imported} of ${total} row(s) imported`;
}

/**
 * Rows the source file holds for a sheet: the client cuts `rows` to the import limit and sends the real
 * count as `totalRows`, so the note says "20000 of 25000", not "20000 of 20000" (#628).
 */
export function sourceRowCount(sheet: BlueprintSheet): number {
  const sent = sheet.rows?.length ?? 0;
  const total = Number(sheet.totalRows);
  return Number.isFinite(total) && total > sent ? Math.floor(total) : sent;
}

/** The sheet a table came from (by its label, or by the name the sheet would get). */
function sheetFor(table: DataModelTable, sheets: BlueprintSheet[]): BlueprintSheet | undefined {
  return sheets.find((s) => s.name === table.label || sanitizeColumnName(s.name, 0) === table.name);
}

/** Cast the sheet's rows to the table's columns; rows that do not fit are counted, not inserted. */
export function rowsForTable(table: DataModelTable, sheet: BlueprintSheet) {
  const format = detectValueFormat(sheet.rows ?? []);
  // Each sheet column feeds at most one table column (#112). With `indexOf`, a second
  // column under the same header (two "Score" columns, or two blank headers) read the
  // first one's cells: a number column then got text, every row failed the cast and
  // the table stayed empty. Columns are matched in order to the next unused header.
  const headers = (sheet.headers ?? []).map((h) => String(h ?? ''));
  const used = new Set<number>();
  const take = (name: string, same: (h: string) => boolean): number => {
    const idx = headers.findIndex((h, i) => !used.has(i) && same(h));
    if (idx >= 0) used.add(idx);
    return idx;
  };
  const cols = table.columns
    .map((c) => {
      const original = String(c.originalName ?? '');
      let idx = take(original, (h) => h === original);
      if (idx < 0) idx = take(original, (h) => h.trim() === original.trim());
      return { c, idx };
    })
    .filter((x) => x.idx >= 0);
  const rows: unknown[][] = [];
  let skipped = 0;
  for (const raw of sheet.rows ?? []) {
    const out: unknown[] = [];
    let ok = true;
    for (const { c, idx } of cols) {
      const v = castValue(raw[idx], c.type, c.nullable, format);
      if (!v.ok) {
        ok = false;
        break;
      }
      out.push(v.value);
    }
    if (ok) rows.push(out);
    else skipped++;
  }
  return { columns: cols.map((x) => x.c.name), rows, skipped };
}

/** A Generate still marked as running after this long was cut off by a restart. */
const GENERATION_LOST_MS = 30 * 60_000;

/**
 * Excel/CSV → application blueprint. This slice covers the analyze → draft →
 * approve lifecycle (data-model inference + heuristic business/application
 * model). DDL generation and the runtime renderer are layered on later.
 * Re-implemented from the askin concept using our own patterns (no code copied).
 */
@Injectable()
export class BlueprintService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly collections: CollectionService,
  ) {}

  private async assertTeam(teamId: string, userId?: string): Promise<void> {
    if (!userId) throw new ForbiddenException(coded('AUTHENTICATION_REQUIRED', 'Authentication required'));
    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
      select: { id: true },
    });
    if (!member) throw new ForbiddenException(coded('NOT_YOUR_TEAM', 'You are not a member of this team'));
  }

  async analyze(input: AnalyzeBlueprintInput, userId?: string) {
    if (!input?.teamId) throw new BadRequestException('teamId is required');
    if (!Array.isArray(input.sheets) || input.sheets.length === 0) {
      throw new BadRequestException('at least one sheet is required');
    }
    await this.assertTeam(input.teamId, userId);

    const dataModel = buildDataModel(input);
    if (dataModel.tables.length === 0) {
      throw new BadRequestException(coded('BLUEPRINT_NO_TABLES_IN_SHEETS', 'no usable tables found in the provided sheets'));
    }
    const domain = detectDomain(dataModel);
    const businessModel = buildBusinessModel(dataModel, domain);
    const applicationModel = buildApplicationModel(dataModel, domain, input.name);

    return this.prisma.blueprint.create({
      data: {
        teamId: input.teamId,
        projectId: input.projectId ?? null,
        name: applicationModel.name,
        status: 'DRAFT',
        domain,
        dataModel: dataModel as unknown as Prisma.InputJsonValue,
        businessModel: businessModel as unknown as Prisma.InputJsonValue,
        applicationModel: applicationModel as unknown as Prisma.InputJsonValue,
        createdBy: userId ?? null,
      },
    });
  }

  async list(teamId: string, userId?: string) {
    // Without a team id Prisma rejects the lookup and the caller saw a 500 (#621).
    if (!teamId || typeof teamId !== 'string') {
      throw new BadRequestException('teamId query parameter is required');
    }
    await this.assertTeam(teamId, userId);
    return this.prisma.blueprint.findMany({
      where: { teamId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        status: true,
        domain: true,
        projectId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async get(id: string, userId?: string) {
    const blueprint = await this.prisma.blueprint.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: 'desc' } } },
    });
    if (!blueprint) throw new NotFoundException(coded('BLUEPRINT_NOT_FOUND', 'Blueprint not found'));
    await this.assertTeam(blueprint.teamId, userId);
    // A restart in the middle of Generate left the status on GENERATING for good, and every action refused.
    if (blueprint.status === 'GENERATING' && Date.now() - new Date(blueprint.updatedAt).getTime() > GENERATION_LOST_MS) {
      await this.prisma.blueprint.updateMany({
        where: { id, status: 'GENERATING', updatedAt: blueprint.updatedAt },
        data: { status: 'FAILED' },
      });
      return { ...blueprint, status: 'FAILED' as const };
    }
    return blueprint;
  }

  /** The blueprint, for a change that must not cross a run of Generate. */
  private async getIdle(id: string, userId?: string) {
    const blueprint = await this.get(id, userId);
    if (blueprint.status === 'GENERATING') {
      throw new BadRequestException(coded('BLUEPRINT_GENERATING', 'Tables are being generated; try again in a moment'));
    }
    return blueprint;
  }

  /**
   * Edit the data model by hand (table/column names, types, nullability, columns,
   * primary keys, links) and/or rename the app. The application model is rebuilt from the edited tables, so
   * a draft must be approved again; a generated blueprint stays migratable.
   */
  async update(id: string, input: UpdateBlueprintInput, userId?: string) {
    const blueprint = await this.getIdle(id, userId);
    if (input?.dataModel === undefined && input?.name === undefined) {
      throw new BadRequestException('dataModel or name is required');
    }
    const name = input.name?.trim() || blueprint.name;
    if (input.dataModel === undefined) {
      return this.prisma.blueprint.update({ where: { id: blueprint.id }, data: { name } });
    }
    const dataModel = sanitizeDataModel(input.dataModel);
    const domain = detectDomain(dataModel);
    const applicationModel = buildApplicationModel(dataModel, domain, name);
    return this.prisma.blueprint.update({
      where: { id: blueprint.id },
      data: {
        name: applicationModel.name,
        domain,
        dataModel: dataModel as unknown as Prisma.InputJsonValue,
        businessModel: buildBusinessModel(dataModel, domain) as unknown as Prisma.InputJsonValue,
        applicationModel: applicationModel as unknown as Prisma.InputJsonValue,
        status: blueprint.generatedDataModel ? 'APPROVED' : 'DRAFT',
      },
    });
  }

  /** Approve (or edit) the ApplicationModel; records an immutable version. */
  async approve(id: string, applicationModel: ApplicationModel, userId?: string) {
    const blueprint = await this.getIdle(id, userId);
    if (!applicationModel?.name || !Array.isArray(applicationModel.tables)) {
      throw new BadRequestException('a valid applicationModel is required');
    }
    const last = await this.prisma.applicationVersion.findFirst({
      where: { blueprintId: id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const nextVersion = (last?.version ?? 0) + 1;

    const [updated] = await this.prisma.$transaction([
      this.prisma.blueprint.update({
        where: { id: blueprint.id },
        data: {
          status: 'APPROVED',
          name: applicationModel.name,
          applicationModel: applicationModel as unknown as Prisma.InputJsonValue,
        },
      }),
      this.prisma.applicationVersion.create({
        data: {
          blueprintId: id,
          version: nextVersion,
          applicationModel: applicationModel as unknown as Prisma.InputJsonValue,
          changeSummary: nextVersion === 1 ? 'Initial approval' : 'Updated application model',
          createdBy: userId ?? null,
        },
      }),
    ]);
    return updated;
  }

  /**
   * Generate real relational tables in the target project's database from the
   * approved data model. Idempotent per table (skips ones that already exist).
   * The created tables appear in the project's existing Data/Tables views.
   */
  async generate(
    id: string,
    projectId: string | undefined,
    userId?: string,
    sheets?: BlueprintSheet[],
  ) {
    const blueprint = await this.getIdle(id, userId);
    const targetProjectId = projectId || blueprint.projectId || undefined;
    if (!targetProjectId) {
      throw new BadRequestException('A target projectId is required to generate');
    }
    // FAILED was approved before its run started; trying again is what the page offers.
    if (!['APPROVED', 'GENERATED', 'FAILED'].includes(blueprint.status)) {
      throw new BadRequestException(coded('BLUEPRINT_NOT_APPROVED', 'Blueprint must be approved before generation'));
    }
    const dataModel = blueprint.dataModel as unknown as DataModel;
    if (!dataModel?.tables?.length) {
      throw new BadRequestException(coded('BLUEPRINT_EMPTY', 'Blueprint has no tables to generate'));
    }

    // One request generates; a second click meanwhile would run into the first one's half-made tables.
    const taken = await this.prisma.blueprint.updateMany({
      where: { id: blueprint.id, status: blueprint.status },
      data: { status: 'GENERATING', projectId: targetProjectId },
    });
    if (taken.count === 0) throw new ConflictException(coded('BLUEPRINT_GENERATING', 'Tables are being generated; try again in a moment'));

    const results: Array<{ table: string; created: boolean; reason?: string }> = [];
    try {
      for (const table of dataModel.tables) {
        const columns = table.columns.map((c) => ({
          name: c.name,
          type: PG_TYPE[c.type] ?? 'TEXT',
          nullable: c.nullable,
        }));
        const res = await this.collections.createRelationalTable(
          targetProjectId,
          table.name,
          columns,
          userId,
          table.primaryKey,
        );
        results.push({ table: table.name, ...res });
      }
      // Fill only the tables created just now and link them; an existing table is never touched.
      const createdNames = new Set(results.filter((r) => r.created).map((r) => r.table));
      const notes: string[] = [];
      const toFill: Array<{ name: string; columns: string[]; rows: unknown[][] }> = [];
      const sheetRowCounts = new Map<string, number>();
      if (Array.isArray(sheets) && sheets.length > 0) {
        for (const t of dataModel.tables.filter((x) => !createdNames.has(x.name))) {
          notes.push(`${t.name}: the table already existed, so its rows were not imported (an existing table is never written to)`);
        }
        for (const t of dataModel.tables.filter((x) => createdNames.has(x.name))) {
          const sheet = sheetFor(t, sheets);
          if (!sheet) {
            notes.push(`${t.name}: no sheet named "${t.label}" in the uploaded file, so no rows were imported`);
            continue;
          }
          const { columns, rows, skipped } = rowsForTable(t, sheet);
          if (skipped) notes.push(`${t.name}: ${skipped} row(s) did not fit the column types and were skipped`);
          toFill.push({ name: t.name, columns, rows });
          sheetRowCounts.set(t.name, sourceRowCount(sheet));
        }
      }
      const links = (dataModel.relations ?? []).filter(
        (r) => createdNames.has(r.fromTable) && createdNames.has(r.toTable),
      );
      let rowCounts: Record<string, number> = {};
      let linked: TableLink[] = [];
      if (toFill.length > 0 || links.length > 0) {
        const filled = await this.collections.populateGeneratedTables(targetProjectId, toFill, links, userId);
        rowCounts = filled.inserted;
        linked = filled.linked;
        // One plain line per table: how many of the file's rows landed (#611).
        for (const [name, total] of sheetRowCounts) {
          notes.push(importSummary(name, filled.inserted[name] ?? 0, total));
        }
        notes.push(...filled.notes);
      }
      if (createdNames.size > 0) {
        notes.push(
          'Row-level security is on and only the service key has a policy: add policies before reading these tables with the anon or user key.',
        );
      }

      // The snapshot moves forward only for what was really created. A table that already
      // existed keeps its last generated shape, so "Plan changes" still sees the difference.
      const generated = blueprint.generatedDataModel as unknown as DataModel | null;
      const previous = generated?.tables ?? [];
      const prior = new Map(previous.map((t) => [t.name, t]));
      const snapshotTables = dataModel.tables.map((t) =>
        createdNames.has(t.name) ? t : (prior.get(t.name) ?? t),
      );
      for (const t of previous) if (!dataModel.tables.some((x) => x.name === t.name)) snapshotTables.push(t);
      // The same goes for links: only those that are really in the database.
      const snapshotRelations = [
        ...(generated?.relations ?? []).filter((r) => !createdNames.has(r.fromTable) && !createdNames.has(r.toTable)),
        ...linked,
      ];
      const snapshot: DataModel = { ...dataModel, tables: snapshotTables, relations: snapshotRelations };
      const pendingChanges = diffDataModels(snapshot, dataModel).changes.length > 0;
      await this.prisma.blueprint.update({
        where: { id: blueprint.id },
        data: {
          status: 'GENERATED',
          generatedDataModel: snapshot as unknown as Prisma.InputJsonValue,
        },
      });
      return {
        status: 'GENERATED',
        projectId: targetProjectId,
        tables: results,
        created: createdNames.size,
        skipped: results.length - createdNames.size,
        rows: rowCounts,
        pendingChanges,
        notes,
      };
    } catch (e) {
      await this.prisma.blueprint.update({
        where: { id: blueprint.id },
        data: { status: 'FAILED' },
      });
      throw e;
    }
  }

  /**
   * Re-analyze new sheets into an existing blueprint, updating its data model
   * (so a schema migration can be planned against the generated snapshot).
   */
  async resync(
    id: string,
    input: { sheets: AnalyzeBlueprintInput['sheets']; name?: string },
    userId?: string,
  ) {
    const blueprint = await this.getIdle(id, userId);
    if (!Array.isArray(input?.sheets) || input.sheets.length === 0) {
      throw new BadRequestException('at least one sheet is required');
    }
    const fromFile = buildDataModel({ teamId: blueprint.teamId, sheets: input.sheets });
    if (fromFile.tables.length === 0) {
      throw new BadRequestException(coded('BLUEPRINT_NO_TABLES_IN_SHEETS', 'no usable tables found in the provided sheets'));
    }
    const dataModel = carryOverKeys(blueprint.dataModel as unknown as DataModel, fromFile);
    const domain = detectDomain(dataModel);
    const businessModel = buildBusinessModel(dataModel, domain);
    const applicationModel = buildApplicationModel(dataModel, domain, input.name || blueprint.name);

    return this.prisma.blueprint.update({
      where: { id: blueprint.id },
      data: {
        domain,
        dataModel: dataModel as unknown as Prisma.InputJsonValue,
        businessModel: businessModel as unknown as Prisma.InputJsonValue,
        applicationModel: applicationModel as unknown as Prisma.InputJsonValue,
        // Keep it actionable: if already generated, it stays migratable.
        status: blueprint.generatedDataModel ? 'APPROVED' : 'DRAFT',
      },
    });
  }

  async remove(id: string, userId?: string) {
    const blueprint = await this.getIdle(id, userId);
    await this.prisma.blueprint.delete({ where: { id: blueprint.id } });
    return { deleted: true };
  }
}

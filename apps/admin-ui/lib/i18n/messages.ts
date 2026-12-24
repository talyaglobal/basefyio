import type { AnyLocaleCode } from '@basefyio/i18n';
import { overEnglish } from '@/lib/i18n/over-english';
import account from '../../messages/en/account.json';
import advisorSection from '../../messages/en/advisorSection.json';
import advisorRules from '../../messages/en/advisorRules.json';
import advisors from '../../messages/en/advisors.json';
import apiExplorer from '../../messages/en/apiExplorer.json';
import apiTokens from '../../messages/en/apiTokens.json';
import assistant from '../../messages/en/assistant.json';
import auth from '../../messages/en/auth.json';
import backupExport from '../../messages/en/backupExport.json';
import backups from '../../messages/en/backups.json';
import billing from '../../messages/en/billing.json';
import branches from '../../messages/en/branches.json';
import blueprints from '../../messages/en/blueprints.json';
import changelog from '../../messages/en/changelog.json';
import common from '../../messages/en/common.json';
import connectPage from '../../messages/en/connectPage.json';
import consoleAdmin from '../../messages/en/consoleAdmin.json';
import consoleAdminAudit from '../../messages/en/consoleAdminAudit.json';
import consoleAdminOrganizations from '../../messages/en/consoleAdminOrganizations.json';
import consoleAdminPermissions from '../../messages/en/consoleAdminPermissions.json';
import consoleAdminPlans from '../../messages/en/consoleAdminPlans.json';
import consoleAdminReports from '../../messages/en/consoleAdminReports.json';
import consoleAdminStripe from '../../messages/en/consoleAdminStripe.json';
import consoleAdminTraffic from '../../messages/en/consoleAdminTraffic.json';
import consoleAdminUsers from '../../messages/en/consoleAdminUsers.json';
import consoleAlerts from '../../messages/en/consoleAlerts.json';
import consoleCostsPage from '../../messages/en/consoleCostsPage.json';
import consoleFunctions from '../../messages/en/consoleFunctions.json';
import consoleReliability from '../../messages/en/consoleReliability.json';
import consoleStorage from '../../messages/en/consoleStorage.json';
import consoleTechdocs from '../../messages/en/consoleTechdocs.json';
import consoleTests from '../../messages/en/consoleTests.json';
import consoleCosts from '../../messages/en/consoleCosts.json';
import consoleDecks from '../../messages/en/consoleDecks.json';
import consoleGuide from '../../messages/en/consoleGuide.json';
import consolePricing from '../../messages/en/consolePricing.json';
import consoleQuickbooks from '../../messages/en/consoleQuickbooks.json';
import consoleCapacity from '../../messages/en/consoleCapacity.json';
import consoleHome from '../../messages/en/consoleHome.json';
import consoleShell from '../../messages/en/consoleShell.json';
import consoleCareers from '../../messages/en/consoleCareers.json';
import consoleMarketing from '../../messages/en/consoleMarketing.json';
import consoleProjects from '../../messages/en/consoleProjects.json';
import consoleSeo from '../../messages/en/consoleSeo.json';
import contextHelp from '../../messages/en/contextHelp.json';
import dataAccess from '../../messages/en/dataAccess.json';
import database from '../../messages/en/database.json';
import documents from '../../messages/en/documents.json';
import embeddings from '../../messages/en/embeddings.json';
import costs from '../../messages/en/costs.json';
import databaseAdvisor from '../../messages/en/databaseAdvisor.json';
import createProject from '../../messages/en/createProject.json';
import errors from '../../messages/en/errors.json';
import feedbackComposer from '../../messages/en/feedbackComposer.json';
import feedbacks from '../../messages/en/feedbacks.json';
import flows from '../../messages/en/flows.json';
import functions from '../../messages/en/functions.json';
import functionsSettings from '../../messages/en/functionsSettings.json';
import functionsUsage from '../../messages/en/functionsUsage.json';
import globalError from '../../messages/en/globalError.json';
import home from '../../messages/en/home.json';
import importData from '../../messages/en/importData.json';
import importReport from '../../messages/en/importReport.json';
import integrations from '../../messages/en/integrations.json';
import mcp from '../../messages/en/mcp.json';
import migration from '../../messages/en/migration.json';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationRepo from '../../messages/en/migrationRepo.json';
import migrationScreen from '../../messages/en/migrationScreen.json';
import notifications from '../../messages/en/notifications.json';
import org from '../../messages/en/org.json';
import organizations from '../../messages/en/organizations.json';
import pageGuide from '../../messages/en/pageGuide.json';
import projectAuth from '../../messages/en/projectAuth.json';
import projectLogs from '../../messages/en/projectLogs.json';
import projectShell from '../../messages/en/projectShell.json';
import projectSettings from '../../messages/en/projectSettings.json';
import projects from '../../messages/en/projects.json';
import projectsOverview from '../../messages/en/projectsOverview.json';
import projectsPlan from '../../messages/en/projectsPlan.json';
import projectsSetup from '../../messages/en/projectsSetup.json';
import realtime from '../../messages/en/realtime.json';
import rlsPolicies from '../../messages/en/rlsPolicies.json';
import serverErrors from '../../messages/en/serverErrors.json';
import serverTexts from '../../messages/en/serverTexts.json';
import shell from '../../messages/en/shell.json';
import storage from '../../messages/en/storage.json';
import sqlWorkbench from '../../messages/en/sqlWorkbench.json';
import tableCreate from '../../messages/en/tableCreate.json';
import tableDedupe from '../../messages/en/tableDedupe.json';
import tableEditor from '../../messages/en/tableEditor.json';
import tableKeys from '../../messages/en/tableKeys.json';
import team from '../../messages/en/team.json';
import tours from '../../messages/en/tours.json';
import trash from '../../messages/en/trash.json';
import usage from '../../messages/en/usage.json';
import usageChart from '../../messages/en/usageChart.json';
import usageMeter from '../../messages/en/usageMeter.json';

/**
 * The source catalogs. A new namespace is a file in messages/en plus an entry here. Server only: a
 * client component that imports a value from this file ships every catalog to the browser.
 */
const ENGLISH = {
  account,
  advisorSection,
  advisorRules,
  advisors,
  apiExplorer,
  apiTokens,
  assistant,
  auth,
  backupExport,
  backups,
  billing,
  branches,
  blueprints,
  changelog,
  common,
  connectPage,
  consoleAdmin,
  consoleAdminAudit,
  consoleAdminOrganizations,
  consoleAdminPermissions,
  consoleAdminPlans,
  consoleAdminReports,
  consoleAdminStripe,
  consoleAdminTraffic,
  consoleAdminUsers,
  consoleAlerts,
  consoleCostsPage,
  consoleFunctions,
  consoleReliability,
  consoleStorage,
  consoleTechdocs,
  consoleTests,
  consoleCosts,
  consoleDecks,
  consoleGuide,
  consolePricing,
  consoleQuickbooks,
  consoleCapacity,
  consoleHome,
  consoleShell,
  consoleCareers,
  consoleMarketing,
  consoleProjects,
  consoleSeo,
  contextHelp,
  dataAccess,
  database,
  documents,
  embeddings,
  costs,
  databaseAdvisor,
  createProject,
  errors,
  feedbackComposer,
  feedbacks,
  flows,
  functions,
  functionsSettings,
  functionsUsage,
  globalError,
  home,
  importData,
  importReport,
  integrations,
  mcp,
  migration,
  migrationConsole,
  migrationRepo,
  migrationScreen,
  notifications,
  org,
  organizations,
  pageGuide,
  projectAuth,
  projectLogs,
  projectShell,
  projectSettings,
  projects,
  projectsOverview,
  projectsPlan,
  projectsSetup,
  realtime,
  rlsPolicies,
  serverErrors,
  serverTexts,
  shell,
  storage,
  sqlWorkbench,
  tableCreate,
  tableDedupe,
  tableEditor,
  tableKeys,
  team,
  tours,
  trash,
  usage,
  usageChart,
  usageMeter,
};

export type AppMessages = typeof ENGLISH;
export type Namespace = keyof AppMessages;

/**
 * What the root layout gives to every page. Everything else belongs to a segment
 * (components/segment-messages.tsx) or comes with a component that opens later (components/on-demand.tsx).
 */
export const ROOT_NAMESPACES = ['common', 'errors', 'notifications'] as const satisfies readonly Namespace[];

async function loadNamespace(locale: AnyLocaleCode, namespace: string): Promise<unknown> {
  try {
    return (await import(`../../messages/${locale}/${namespace}.json`)).default;
  } catch {
    // Not translated yet: the whole namespace stays English.
    return undefined;
  }
}

/** All namespaces of a language with English under them. Use loadMessages(), which keeps the result. */
export async function mergeWithEnglish(locale: AnyLocaleCode, load = loadNamespace): Promise<AppMessages> {
  const names = Object.keys(ENGLISH) as Namespace[];
  const loaded = await Promise.all(names.map(async (n) => [n, await load(locale, n)] as const));
  return overEnglish(ENGLISH, Object.fromEntries(loaded));
}

const merged = new Map<AnyLocaleCode, Promise<AppMessages>>();

/** Every namespace of one language, for the server. Merged once per language and process. */
export function loadMessages(locale: AnyLocaleCode): Promise<AppMessages> {
  if (locale === 'en') return Promise.resolve(ENGLISH);
  let messages = merged.get(locale);
  if (!messages) merged.set(locale, (messages = mergeWithEnglish(locale)));
  return messages;
}

/** Only the named namespaces: what a layout hands to the browser. */
export async function pickMessages<N extends Namespace>(
  locale: AnyLocaleCode,
  namespaces: readonly N[],
): Promise<Pick<AppMessages, N>> {
  const all = await loadMessages(locale);
  return Object.fromEntries(namespaces.map((n) => [n, all[n]])) as Pick<AppMessages, N>;
}

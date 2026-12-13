import inquirer from 'inquirer';
import chalk from 'chalk';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { apiClient, handleApiError } from '../lib/api.js';
import { setProjectConfig, isLoggedIn, writeEnvFile, missingEnvHint } from '../lib/config.js';
import { success, error, warning, createSpinner } from '../lib/ui.js';
import { resolveProjectSecrets } from '../lib/secrets.js';

interface LinkOptions {
  projectId?: string;
  /** commander's `--no-env` sets this to false. */
  env?: boolean;
  forceEnv?: boolean;
}

/**
 * Whether `link` may write credentials into `<cwd>/.env`. Never in the home directory
 * (a stray .env there leaks to every tool that scans it) unless `--force-env`.
 */
export function envWriteDecision(cwd: string, home: string, opts: { env?: boolean; forceEnv?: boolean }):
  { write: boolean; reason?: string } {
  if (opts.env === false) return { write: false, reason: 'skipped (--no-env)' };
  if (path.resolve(cwd) === path.resolve(home) && !opts.forceEnv) {
    return {
      write: false,
      reason: 'this is your home directory, so no .env was written. cd into the project folder and run  basefyio link  there, or add --force-env',
    };
  }
  return { write: true };
}

/** In a git work tree whose .gitignore does not cover `.env`, return a warning. */
async function gitignoreWarning(cwd: string): Promise<string | null> {
  let dir = path.resolve(cwd);
  for (;;) {
    try {
      await fs.stat(path.join(dir, '.git'));
      break;
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }
  try {
    const ignore = await fs.readFile(path.join(dir, '.gitignore'), 'utf-8');
    if (ignore.split('\n').some((l) => /^\/?\.env(\*|\.\*)?\/?$/.test(l.trim()))) return null;
  } catch { /* no .gitignore */ }
  return '.env is not in this repository\'s .gitignore: it holds your database password and service key, so add it before you commit.';
}

/**
 * Order the picker so the most recently created project is first (and therefore
 * pre-selected by the list prompt) — the one you just made is what you usually
 * want to link. Projects with no creation date sink below the dated ones, and
 * ties fall back to a locale-aware name sort for a stable order.
 */
export function sortProjectsByNewest<T extends { createdAt?: string; name: string }>(
  projects: T[],
): T[] {
  const ts = (p: { createdAt?: string }) => {
    const t = p.createdAt ? new Date(p.createdAt).getTime() : NaN;
    return Number.isFinite(t) ? t : -Infinity;
  };
  return [...projects].sort(
    (a, b) => ts(b) - ts(a) || a.name.localeCompare(b.name, 'tr', { sensitivity: 'base' }),
  );
}

export async function linkCommand(options: LinkOptions) {
  if (!isLoggedIn()) {
    error('Not logged in. Run:  basefyio login');
    process.exit(1);
  }

  try {
    let projectId = options.projectId;

    if (!projectId) {
      const spinner = createSpinner('Loading projects…');
      const teams = await apiClient.getTeams();

      let allProjects: any[] = [];
      for (const team of teams) {
        const projects = await apiClient.getProjects(team.id);
        allProjects.push(
          ...projects.map((p: any) => ({ ...p, teamName: team.name })),
        );
      }
      spinner.stop();

      allProjects = sortProjectsByNewest(allProjects);

      if (!allProjects.length) {
        error('No projects found. Create one first:  basefyio init');
        process.exit(1);
      }

      const { selected } = await inquirer.prompt([
        {
          type: 'list',
          name: 'selected',
          message: 'Select a project to link:',
          choices: allProjects.map((p, i) => ({
            name:
              `${p.name}  ${chalk.gray(p.slug)}  ${chalk.gray('— ' + p.teamName)}` +
              (i === 0 ? chalk.green('  · newest') : ''),
            value: p.id,
          })),
        },
      ]);

      projectId = selected;
    }

    const spinner = createSpinner('Linking…');
    const project = await apiClient.getProject(projectId!);

    let connect: Awaited<ReturnType<typeof apiClient.getProjectConnect>> | undefined;
    try {
      connect = await apiClient.getProjectConnect(projectId!);
    } catch {
      /* older API — fall back to project row URLs */
    }

    await setProjectConfig({
      projectId: project.id,
      projectName: project.name,
      projectSlug: project.slug,
      teamId: project.teamId,
      linkedAt: new Date().toISOString(),
    });

    // The project read carries no password or service key on a current server (#14); the
    // reveal endpoint does. An older server has no reveal route but still returns the fields.
    const resolved = await resolveProjectSecrets(() => apiClient.revealProjectSecrets(projectId!), {
      project,
      connect,
    });

    const decision = envWriteDecision(process.cwd(), os.homedir(), options);
    const missing = decision.write ? await writeEnvFile(project, connect, resolved.secrets) : [];

    spinner.succeed(`Linked to ${chalk.cyan(project.name)}`);
    if (resolved.message) warning(resolved.message);
    const hint = missingEnvHint(missing);
    if (hint) warning(hint);
    console.log();
    console.log(`    ${chalk.gray('Database')}      ${project.dbName}`);
    console.log(`    ${chalk.gray('Realm')}         ${project.keycloakRealm}`);
    console.log();
    if (decision.write) {
      success(`Credentials saved to ${path.join(process.cwd(), '.env')}`);
      const gi = await gitignoreWarning(process.cwd());
      if (gi) warning(gi);
    } else {
      warning(`Credentials not saved: ${decision.reason}`);
    }
    console.log(chalk.gray('  Run  basefyio status  to see full connection details'));
  } catch (err) {
    await handleApiError(err);
  }
}

export async function unlinkProject() {
  try {
    await fs.rm('.basefyio', { recursive: true, force: true });
    success('Project unlinked');
  } catch (err: any) {
    error(`Failed to unlink: ${err.message}`);
  }
}

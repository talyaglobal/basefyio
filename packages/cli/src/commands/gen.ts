import chalk from 'chalk';
import fs from 'fs/promises';
import path from 'path';
import { handleApiError } from '../lib/api.js';
import { generateClient } from '../lib/client-template.js';
import { getProjectConfig, getLocalEnv, NOT_LINKED_MESSAGE } from '../lib/config.js';
import { loadSchema, schemaToTypes } from '../lib/schema.js';
import { success, error, info, createSpinner } from '../lib/ui.js';

interface GenTypesOptions {
  output?: string;
}

export async function genTypes(options: GenTypesOptions) {
  console.log(chalk.bold.cyan('Generate TypeScript Types\n'));

  const config = await getProjectConfig();
  if (!config) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  const spinner = createSpinner('Generating types from database schema...');

  try {
    const env = await getLocalEnv();
    const types = schemaToTypes(await loadSchema(env.DATABASE_URL!));
    const outputDir = options.output || 'types';
    await fs.mkdir(outputDir, { recursive: true });
    const outputPath = path.join(outputDir, 'database.ts');
    await fs.writeFile(outputPath, types);

    spinner.succeed('Types generated successfully');
    success(`Written to ${chalk.cyan(outputPath)}`);
  } catch (err) {
    spinner.fail('Failed to generate types');
    await handleApiError(err);
  }
}

interface GenClientOptions {
  lang?: string;
  output?: string;
}

export async function genClient(options: GenClientOptions) {
  console.log(chalk.bold.cyan('Generate API Client\n'));

  const config = await getProjectConfig();
  if (!config?.projectId) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  const spinner = createSpinner('Generating API client...');

  try {
    const lang = options.lang || 'typescript';
    const outputDir = options.output || 'lib';

    const client = generateClient(lang, config.projectId);
    if (!client) throw new Error(`Unsupported language: ${lang}. Use typescript, javascript or python.`);
    await fs.mkdir(outputDir, { recursive: true });
    await fs.writeFile(path.join(outputDir, client.file), client.content);

    spinner.succeed('Client generated successfully');
    success(`Written to ${chalk.cyan(path.join(outputDir, client.file))}`);
    info(`It needs this package in your project:  ${client.install}`);
  } catch (err) {
    spinner.fail('Failed to generate client');
    await handleApiError(err);
  }
}

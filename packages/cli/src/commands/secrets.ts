import chalk from 'chalk';
import { getProjectConfig, setLocalEnv, unsetLocalEnv, getLocalEnv, NOT_LINKED_MESSAGE } from '../lib/config.js';
import { error, success, info, printKeyValue } from '../lib/ui.js';

export async function listSecrets() {
  console.log(chalk.bold.cyan('Environment Secrets\n'));

  const config = await getProjectConfig();
  if (!config) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  try {
    const env = await getLocalEnv();
    
    if (Object.keys(env).length === 0) {
      info('No secrets configured');
      console.log();
      console.log(chalk.gray('Add a secret with:'), chalk.cyan('basefyio secrets set KEY VALUE'));
      console.log(chalk.gray('Secrets for Functions live on the server:'), chalk.cyan('basefyio functions secrets list'));
      return;
    }

    const masked = Object.fromEntries(Object.entries(env).map(([key, value]) => [key, shownValue(key, value)]));
    printKeyValue(masked);
    
    console.log();
    console.log(chalk.gray(`Total: ${Object.keys(env).length} secret(s)`));
    console.log(chalk.gray('Secrets for Functions live on the server:'), chalk.cyan('basefyio functions secrets list'));
  } catch (err: any) {
    error(`Failed to list secrets: ${err.message}`);
  }
}

export async function setSecret(key: string, value: string) {
  console.log(chalk.bold.cyan('Set Secret\n'));

  const config = await getProjectConfig();
  if (!config) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  try {
    await setLocalEnv(key, value);
    success(`Secret ${chalk.cyan(key)} set successfully`);
    
    console.log();
    info('Secret saved to .env file');
    info('This is your local .env only. Functions read their secrets from the server:  basefyio functions secrets set NAME=value');
  } catch (err: any) {
    error(`Failed to set secret: ${err.message}`);
    process.exitCode = 1;
  }
}

export async function unsetSecret(key: string) {
  console.log(chalk.bold.cyan('Remove Secret\n'));

  const config = await getProjectConfig();
  if (!config) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  try {
    await unsetLocalEnv(key);
    success(`Secret ${chalk.cyan(key)} removed successfully`);
  } catch (err: any) {
    error(`Failed to remove secret: ${err.message}`);
    process.exitCode = 1;
  }
}

function maskValue(value: string): string {
  if (value.length <= 8) {
    return '*'.repeat(value.length);
  }
  
  return value.substring(0, 4) + '*'.repeat(value.length - 8) + value.substring(value.length - 4);
}

/** What `secrets list` prints: a sensitive value masked, and the password inside a connection URL hidden. */
export function shownValue(key: string, value: string): string {
  if (['PASSWORD', 'SECRET', 'KEY', 'TOKEN'].some((s) => key.toUpperCase().includes(s))) return maskValue(value);
  return value.replace(/^([a-z][a-z0-9+.-]*:\/\/[^:@/\s]*:)[^\s]*(?=@)/i, '$1****');
}

import axios from 'axios';
import chalk from 'chalk';
import { clearAuthTokens, clearUserConfig, getApiUrl, getRefreshToken } from '../lib/config.js';
import { revokeCliSession } from '../lib/session.js';
import { printLogo } from '../lib/ui.js';

export async function logoutCommand() {
  printLogo();
  // Ends only the CLI's own (offline) session on the server; the dashboard
  // stays signed in. A shared dashboard session is only forgotten locally.
  const apiUrl = getApiUrl();
  await revokeCliSession(getRefreshToken(), (path, body) =>
    axios.post(`${apiUrl}${path}`, body, { timeout: 10_000 }),
  );
  clearAuthTokens();
  clearUserConfig();
  console.log(chalk.green('✔ Logged out successfully'));
  console.log(chalk.gray('  Run  basefyio login  to sign in again'));
}

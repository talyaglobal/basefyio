/**
 * What the preview-branch dialog says while its create request runs (#297). The request
 * returns once the branch's database and auth realm exist (20 to 60 seconds); only the
 * copy runs in the background afterwards. Same steps as the project create dialog.
 */
export function branchProgressStep(elapsedSeconds: number): string {
  if (elapsedSeconds < 10) return 'Creating the branch database…';
  if (elapsedSeconds < 25) return 'Setting up authentication and API keys…';
  if (elapsedSeconds < 60) return 'Applying access settings, then starting the copy…';
  return 'Still working: a busy server can take a few minutes.';
}

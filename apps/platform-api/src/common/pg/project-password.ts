interface ProjectReader {
  project: { findFirst(args: any): Promise<any> };
}

/** How long a password that was just read is used for further connections. */
const REUSE_MS = 1_000;

/**
 * The password option for a pool that is kept: asked for each new connection, so a rotated database
 * password is used by every replica at once. With a fixed string a busy pool went on with the old
 * password, and every new connection failed until the pool was idle long enough to be dropped.
 */
export function projectDbPassword(prisma: ProjectReader, projectId: string, initial: string): () => Promise<string> {
  let known = initial;
  let readAt = Date.now();
  return async () => {
    if (Date.now() - readAt < REUSE_MS) return known;
    try {
      const row = await prisma.project.findFirst({ where: { id: projectId }, select: { dbPassword: true } });
      if (row?.dbPassword) {
        known = row.dbPassword;
        readAt = Date.now();
      }
    } catch {
      // The platform database did not answer: the last known password is most likely still right.
    }
    return known;
  };
}

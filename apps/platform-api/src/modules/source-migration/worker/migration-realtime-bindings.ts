import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { WalPublicationService } from '../../realtime-data/wal/wal-publication.service';
import type { RealtimeKind } from '../../realtime-data/realtime-data.types';

/**
 * Stands in for `RealtimeDataService` in the migration worker. A document migration only switches realtime on for
 * the collections it created (`setBinding`); the full service would also subscribe the worker to every realtime
 * fan-out message in the cluster and start the subscriber sweeps, and the worker serves no stream.
 *
 * Same writes as `RealtimeDataService.setBinding`. The api pods' binding caches expire on their own (30 s), as they
 * do today for the replica that did not handle the request.
 */
@Injectable()
export class MigrationRealtimeBindings {
  constructor(
    private readonly prisma: PrismaService,
    private readonly walPublications: WalPublicationService,
  ) {}

  async setBinding(
    projectId: string,
    kind: RealtimeKind,
    entity: string,
    enabled: boolean,
  ): Promise<{ kind: RealtimeKind; entity: string; enabled: boolean }> {
    if (enabled) {
      await this.prisma.realtimeBinding.upsert({
        where: { projectId_kind_entity: { projectId, kind, entity } },
        update: {},
        create: { projectId, kind, entity },
      });
    } else {
      await this.prisma.realtimeBinding.deleteMany({ where: { projectId, kind, entity } });
    }
    this.walPublications.requestReconcile(projectId);
    return { kind, entity, enabled };
  }
}

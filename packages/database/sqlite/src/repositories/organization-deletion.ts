import type {
  BeginOrganizationDeletionInput,
  DeletedOrganization,
  OrganizationDeletion,
  OrganizationDeletionArea,
  OrganizationDeletionAudit,
  OrganizationDeletionCounts,
  OrganizationDeletionRepository,
  PurgeOrganizationResult,
} from "@uniora/core";
import {
  OrganizationError,
  ORGANIZATION_DELETION_AREAS,
  assertAuditInput,
  assertDeletionAudit,
  emptyDeletionCounts,
  sanitizeDeletionReason,
} from "@uniora/core";
import type { SqliteExecutor } from "../executor.js";

interface JobRow {
  organization_id: string;
  requested_by_provider: string;
  requested_by_subject: string;
  reason: string;
  audit_mode: OrganizationDeletionAudit;
  requested_at: string;
  removed: string;
}

interface TombstoneRow {
  id: string;
  created_at: string;
  deleted_at: string;
  deleted_by_provider: string;
  deleted_by_subject: string;
  reason: string;
  audit_mode: OrganizationDeletionAudit;
  removed: string;
}

const JOB_COLUMNS = "organization_id, requested_by_provider, requested_by_subject, reason, audit_mode, requested_at, removed";
const TOMBSTONE_COLUMNS = "id, created_at, deleted_at, deleted_by_provider, deleted_by_subject, reason, audit_mode, removed";

function counts(text: string): OrganizationDeletionCounts {
  return { ...emptyDeletionCounts(), ...(JSON.parse(text) as Partial<OrganizationDeletionCounts>) };
}

const toJob = (row: JobRow): OrganizationDeletion => ({
  organizationId: row.organization_id,
  requestedBy: { provider: row.requested_by_provider, subject: row.requested_by_subject },
  reason: row.reason,
  audit: row.audit_mode,
  requestedAt: new Date(row.requested_at),
  removed: counts(row.removed),
});

const toTombstone = (row: TombstoneRow): DeletedOrganization => ({
  id: row.id,
  createdAt: new Date(row.created_at),
  deletedAt: new Date(row.deleted_at),
  deletedBy: { provider: row.deleted_by_provider, subject: row.deleted_by_subject },
  reason: row.reason,
  audit: row.audit_mode,
  removed: counts(row.removed),
});

const notDeleting = (id: string) => new OrganizationError(`Organization ${id} is not being deleted.`, "organization_not_deleting");
const COMPLETE_BATCH = 10_000;

export function createOrganizationDeletionRepository(db: SqliteExecutor): OrganizationDeletionRepository {
  async function findJob(id: string): Promise<OrganizationDeletion | null> {
    const result = await db.query<JobRow>(`select ${JOB_COLUMNS} from uniora_organization_deletions where organization_id = ?1`, [id]);
    return result.rows[0] ? toJob(result.rows[0]) : null;
  }

  /** Removes up to `limit` rows of one area of the organization (one short transaction is the caller's). Returns how many. */
  async function purgeArea(job: OrganizationDeletion, area: OrganizationDeletionArea, limit: number): Promise<number> {
    const id = job.organizationId;
    switch (area) {
      case "members":
        return (await db.query(`delete from uniora_memberships where rowid in (select rowid from uniora_memberships where organization_id = ?1 limit ?2)`, [id, limit])).rowCount;
      case "invitations":
        return (await db.query(`delete from uniora_invitations where rowid in (select rowid from uniora_invitations where organization_id = ?1 limit ?2)`, [id, limit])).rowCount;
      case "teams":
        // Leaves first: a team with sub-teams cannot be deleted before them.
        return (
          await db.query(
            `delete from uniora_teams where rowid in (
               select t.rowid from uniora_teams t
               where t.organization_id = ?1 and not exists (select 1 from uniora_teams c where c.parent_id = t.id)
               limit ?2)`,
            [id, limit],
          )
        ).rowCount;
      case "supportGrants":
        return (await db.query(`delete from uniora_support_grants where rowid in (select rowid from uniora_support_grants where organization_id = ?1 limit ?2)`, [id, limit])).rowCount;
      case "outboxEvents":
        if (job.audit !== "erase") return 0;
        return (
          await db.query(
            `delete from uniora_outbox where seq in (select seq from uniora_outbox where organization_id = ?1 and type <> 'organization.deleted' limit ?2)`,
            [id, limit],
          )
        ).rowCount;
      case "auditEntries": {
        if (job.audit !== "erase") return 0;
        // Never the newest entry of the log: the next entry chains from it.
        const head = await db.query<{ rowid: number | null }>("select max(rowid) as rowid from uniora_audit_logs");
        const rows = await db.query<{ rowid: number; hash: string | null }>(
          `select rowid, hash from uniora_audit_logs where organization_id = ?1 and rowid <> ?2 limit ?3`,
          [id, head.rows[0]?.rowid ?? -1, limit],
        );
        if (rows.rows.length === 0) return 0;
        // The record comes first, and the log refuses to delete an entry without it.
        const chained = rows.rows.filter((row) => row.hash !== null).map((row) => [row.rowid, row.hash]);
        if (chained.length > 0) {
          await db.query(
            `insert into uniora_audit_log_erasures (seq, hash) select json_extract(value, '$[0]'), json_extract(value, '$[1]') from json_each(?1)`,
            [JSON.stringify(chained)],
          );
        }
        await db.query(`delete from uniora_audit_logs where rowid in (select value from json_each(?1))`, [JSON.stringify(rows.rows.map((row) => row.rowid))]);
        return rows.rows.length;
      }
    }
  }

  async function addCount(id: string, area: OrganizationDeletionArea, removed: number): Promise<void> {
    await db.query(
      `update uniora_organization_deletions set removed = json_set(removed, '$.' || ?2, coalesce(json_extract(removed, '$.' || ?2), 0) + ?3) where organization_id = ?1`,
      [id, area, removed],
    );
  }

  return {
    async begin(input: BeginOrganizationDeletionInput) {
      const audit = assertDeletionAudit(input.audit);
      const reason = sanitizeDeletionReason(input.reason);
      assertAuditInput({ actor: input.actor, action: "organization.deletion_started" });
      return db.atomic(async () => {
        const organization = await db.query<{ status: string }>(`select status from uniora_organizations where id = ?1`, [input.organizationId]);
        if (!organization.rows[0]) throw new OrganizationError(`Organization not found: ${input.organizationId}`, "organization_not_found");
        const existing = await findJob(input.organizationId);
        if (existing) {
          if (existing.audit !== audit) {
            throw new OrganizationError(`This organization is already being deleted with audit "${existing.audit}".`, "organization_deletion_conflict");
          }
          return { deletion: existing, created: false };
        }
        if (organization.rows[0].status !== "archived") {
          throw new OrganizationError("An organization must be archived before it is deleted.", "organization_not_archived");
        }
        const created = await db.query<JobRow>(
          `insert into uniora_organization_deletions (organization_id, requested_by_provider, requested_by_subject, reason, audit_mode, requested_at, removed)
           values (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?6) returning ${JOB_COLUMNS}`,
          [input.organizationId, input.actor.provider, input.actor.subject, reason, audit, JSON.stringify(emptyDeletionCounts())],
        );
        return { deletion: toJob(created.rows[0]!), created: true };
      });
    },

    async purge(organizationId, options): Promise<PurgeOrganizationResult> {
      const limit = Math.max(1, Math.floor(options.limit));
      return db.atomic(async () => {
        const job = await findJob(organizationId);
        if (!job) throw notDeleting(organizationId);
        for (const area of ORGANIZATION_DELETION_AREAS) {
          const removed = await purgeArea(job, area, limit);
          if (removed > 0) {
            await addCount(organizationId, area, removed);
            return { area, removed, done: false };
          }
        }
        return { area: null, removed: 0, done: true };
      });
    },

    async complete(organizationId) {
      return db.atomic(async () => {
        const job = await findJob(organizationId);
        if (!job) throw notDeleting(organizationId);
        const organization = await db.query<{ created_at: string }>(`select created_at from uniora_organizations where id = ?1`, [organizationId]);
        if (!organization.rows[0]) throw new OrganizationError(`Organization not found: ${organizationId}`, "organization_not_found");
        // Whatever the batches did not reach (normally nothing).
        for (const area of ORGANIZATION_DELETION_AREAS) {
          for (;;) {
            const removed = await purgeArea(job, area, COMPLETE_BATCH);
            if (removed === 0) break;
            await addCount(organizationId, area, removed);
          }
        }
        const finished = (await findJob(organizationId))!;
        // The rest of what hangs from the organization goes with its row (foreign keys cascade), and so does the job record.
        await db.query(`delete from uniora_organizations where id = ?1`, [organizationId]);
        const tombstone = await db.query<TombstoneRow>(
          `insert into uniora_deleted_organizations (id, created_at, deleted_at, deleted_by_provider, deleted_by_subject, reason, audit_mode, removed)
           values (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?3, ?4, ?5, ?6, ?7) returning ${TOMBSTONE_COLUMNS}`,
          [organizationId, organization.rows[0].created_at, finished.requestedBy.provider, finished.requestedBy.subject, finished.reason, finished.audit, JSON.stringify(finished.removed)],
        );
        return toTombstone(tombstone.rows[0]!);
      });
    },

    findInProgress: (organizationId) => findJob(organizationId),

    async findDeleted(organizationId) {
      const result = await db.query<TombstoneRow>(`select ${TOMBSTONE_COLUMNS} from uniora_deleted_organizations where id = ?1`, [organizationId]);
      return result.rows[0] ? toTombstone(result.rows[0]) : null;
    },

    async searchInProgress(options = {}) {
      const after = options.after;
      const result = await db.query<JobRow>(
        `select ${JOB_COLUMNS} from uniora_organization_deletions
         where ?1 is null or (requested_at, organization_id) > (?1, ?2)
         order by requested_at asc, organization_id asc
         limit coalesce(?3, -1)`,
        [after?.at.toISOString() ?? null, after?.id ?? null, options.limit ?? null],
      );
      return result.rows.map(toJob);
    },

    async searchDeleted(options = {}) {
      const after = options.after;
      const result = await db.query<TombstoneRow>(
        `select ${TOMBSTONE_COLUMNS} from uniora_deleted_organizations
         where ?1 is null or (deleted_at, id) < (?1, ?2)
         order by deleted_at desc, id desc
         limit coalesce(?3, -1)`,
        [after?.at.toISOString() ?? null, after?.id ?? null, options.limit ?? null],
      );
      return result.rows.map(toTombstone);
    },
  };
}

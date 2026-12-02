import type { Pool } from "pg";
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
import type { Queryable } from "../queryable.js";

interface JobRow {
  organization_id: string;
  requested_by_provider: string;
  requested_by_subject: string;
  reason: string;
  audit_mode: OrganizationDeletionAudit;
  requested_at: Date;
  removed: Partial<OrganizationDeletionCounts>;
}

interface TombstoneRow {
  id: string;
  created_at: Date;
  deleted_at: Date;
  deleted_by_provider: string;
  deleted_by_subject: string;
  reason: string;
  audit_mode: OrganizationDeletionAudit;
  removed: Partial<OrganizationDeletionCounts>;
}

const JOB_COLUMNS = "organization_id, requested_by_provider, requested_by_subject, reason, audit_mode, requested_at, removed";
const TOMBSTONE_COLUMNS = "id, created_at, deleted_at, deleted_by_provider, deleted_by_subject, reason, audit_mode, removed";

const toJob = (row: JobRow): OrganizationDeletion => ({
  organizationId: row.organization_id,
  requestedBy: { provider: row.requested_by_provider, subject: row.requested_by_subject },
  reason: row.reason,
  audit: row.audit_mode,
  requestedAt: row.requested_at,
  removed: { ...emptyDeletionCounts(), ...row.removed },
});

const toTombstone = (row: TombstoneRow): DeletedOrganization => ({
  id: row.id,
  createdAt: row.created_at,
  deletedAt: row.deleted_at,
  deletedBy: { provider: row.deleted_by_provider, subject: row.deleted_by_subject },
  reason: row.reason,
  audit: row.audit_mode,
  removed: { ...emptyDeletionCounts(), ...row.removed },
});

const notDeleting = (id: string) => new OrganizationError(`Organization ${id} is not being deleted.`, "organization_not_deleting");
const COMPLETE_BATCH = 10_000;

/** Runs `work` on one connection inside a transaction; inside `storage.transaction()` the repository is already bound to the caller's client and joins it. */
function transactional(db: Queryable, pool: Pool | undefined) {
  return async function run<T>(work: (q: Queryable) => Promise<T>): Promise<T> {
    if (!pool) return work(db);
    const client = await pool.connect();
    try {
      await client.query("begin");
      const result = await work(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
}

export function createOrganizationDeletionRepository(db: Queryable, pool?: Pool): OrganizationDeletionRepository {
  const run = transactional(db, pool);

  async function findJob(q: Queryable, id: string, forUpdate = false): Promise<OrganizationDeletion | null> {
    const result = await q.query<JobRow>(`select ${JOB_COLUMNS} from uniora.organization_deletions where organization_id = $1${forUpdate ? " for update" : ""}`, [id]);
    return result.rows[0] ? toJob(result.rows[0]) : null;
  }

  /** Removes up to `limit` rows of one area (inside the caller's transaction). Returns how many. */
  async function purgeArea(q: Queryable, job: OrganizationDeletion, area: OrganizationDeletionArea, limit: number): Promise<number> {
    const id = job.organizationId;
    switch (area) {
      case "members":
        return (await q.query(`delete from uniora.memberships where id in (select id from uniora.memberships where organization_id = $1 limit $2)`, [id, limit])).rowCount ?? 0;
      case "invitations":
        return (await q.query(`delete from uniora.invitations where id in (select id from uniora.invitations where organization_id = $1 limit $2)`, [id, limit])).rowCount ?? 0;
      case "teams":
        // Leaves first: a team with sub-teams cannot be deleted before them.
        return (
          (
            await q.query(
              `delete from uniora.teams where id in (
                 select t.id from uniora.teams t
                  where t.organization_id = $1
                    and not exists (select 1 from uniora.teams c where c.organization_id = t.organization_id and c.parent_id = t.id)
                  limit $2)`,
              [id, limit],
            )
          ).rowCount ?? 0
        );
      case "supportGrants":
        return (await q.query(`delete from uniora.support_grants where id in (select id from uniora.support_grants where organization_id = $1 limit $2)`, [id, limit])).rowCount ?? 0;
      case "outboxEvents":
        if (job.audit !== "erase") return 0;
        return (
          (
            await q.query(
              `delete from uniora.outbox where id in (select id from uniora.outbox where organization_id = $1 and type <> 'organization.deleted' limit $2)`,
              [id, limit],
            )
          ).rowCount ?? 0
        );
      case "auditEntries": {
        if (job.audit !== "erase") return 0;
        // Records each entry's position and hash and deletes it; never the newest entry of the log.
        const result = await q.query<{ removed: string }>("select uniora.erase_organization_audit($1, $2)::text as removed", [id, limit]);
        return Number(result.rows[0]?.removed ?? 0);
      }
    }
  }

  async function addCount(q: Queryable, id: string, area: OrganizationDeletionArea, removed: number): Promise<void> {
    await q.query(
      `update uniora.organization_deletions
          set removed = jsonb_set(removed, array[$2::text], to_jsonb(coalesce((removed ->> $2::text)::bigint, 0) + $3::bigint))
        where organization_id = $1`,
      [id, area, removed],
    );
  }

  return {
    async begin(input: BeginOrganizationDeletionInput) {
      const audit = assertDeletionAudit(input.audit);
      const reason = sanitizeDeletionReason(input.reason);
      assertAuditInput({ actor: input.actor, action: "organization.deletion_started" });
      return run(async (q) => {
        // The organization row is locked for the check-then-insert, so two callers cannot both create the job.
        const organization = await q.query<{ status: string }>(`select status from uniora.organizations where id = $1 for update`, [input.organizationId]);
        if (!organization.rows[0]) throw new OrganizationError(`Organization not found: ${input.organizationId}`, "organization_not_found");
        const existing = await findJob(q, input.organizationId);
        if (existing) {
          if (existing.audit !== audit) {
            throw new OrganizationError(`This organization is already being deleted with audit "${existing.audit}".`, "organization_deletion_conflict");
          }
          return { deletion: existing, created: false };
        }
        if (organization.rows[0].status !== "archived") {
          throw new OrganizationError("An organization must be archived before it is deleted.", "organization_not_archived");
        }
        const created = await q.query<JobRow>(
          `insert into uniora.organization_deletions (organization_id, requested_by_provider, requested_by_subject, reason, audit_mode, removed)
           values ($1, $2, $3, $4, $5, $6::jsonb) returning ${JOB_COLUMNS}`,
          [input.organizationId, input.actor.provider, input.actor.subject, reason, audit, JSON.stringify(emptyDeletionCounts())],
        );
        return { deletion: toJob(created.rows[0]!), created: true };
      });
    },

    async purge(organizationId, options): Promise<PurgeOrganizationResult> {
      const limit = Math.max(1, Math.floor(options.limit));
      return run(async (q) => {
        const job = await findJob(q, organizationId);
        if (!job) throw notDeleting(organizationId);
        for (const area of ORGANIZATION_DELETION_AREAS) {
          const removed = await purgeArea(q, job, area, limit);
          if (removed > 0) {
            await addCount(q, organizationId, area, removed);
            return { area, removed, done: false };
          }
        }
        return { area: null, removed: 0, done: true };
      });
    },

    async complete(organizationId) {
      return run(async (q) => {
        // Locks the job: a second driver completing the same deletion waits here and then finds it gone.
        const job = await findJob(q, organizationId, true);
        if (!job) throw notDeleting(organizationId);
        const organization = await q.query<{ created_at: Date }>(`select created_at from uniora.organizations where id = $1`, [organizationId]);
        if (!organization.rows[0]) throw new OrganizationError(`Organization not found: ${organizationId}`, "organization_not_found");
        // Whatever the batches did not reach (normally nothing).
        for (const area of ORGANIZATION_DELETION_AREAS) {
          for (;;) {
            const removed = await purgeArea(q, job, area, COMPLETE_BATCH);
            if (removed === 0) break;
            await addCount(q, organizationId, area, removed);
          }
        }
        const finished = (await findJob(q, organizationId))!;
        // The tombstone first (the retired-id guard only matters for later inserts), then the row: everything that hangs
        // from the organization goes with it (foreign keys cascade), and so does the job record.
        const tombstone = await q.query<TombstoneRow>(
          `insert into uniora.deleted_organizations (id, created_at, deleted_by_provider, deleted_by_subject, reason, audit_mode, removed)
           values ($1, $2, $3, $4, $5, $6, $7::jsonb) returning ${TOMBSTONE_COLUMNS}`,
          [organizationId, organization.rows[0].created_at, finished.requestedBy.provider, finished.requestedBy.subject, finished.reason, finished.audit, JSON.stringify(finished.removed)],
        );
        await q.query(`delete from uniora.organizations where id = $1`, [organizationId]);
        return toTombstone(tombstone.rows[0]!);
      });
    },

    findInProgress: (organizationId) => findJob(db, organizationId),

    async findDeleted(organizationId) {
      const result = await db.query<TombstoneRow>(`select ${TOMBSTONE_COLUMNS} from uniora.deleted_organizations where id = $1`, [organizationId]);
      return result.rows[0] ? toTombstone(result.rows[0]) : null;
    },

    async searchInProgress(options = {}) {
      const after = options.after;
      const result = await db.query<JobRow>(
        `select ${JOB_COLUMNS} from uniora.organization_deletions
          where $1::timestamptz is null or (requested_at, organization_id) > ($1, $2)
          order by requested_at asc, organization_id asc
          limit $3`,
        [after?.at ?? null, after?.id ?? null, options.limit ?? null],
      );
      return result.rows.map(toJob);
    },

    async searchDeleted(options = {}) {
      const after = options.after;
      const result = await db.query<TombstoneRow>(
        `select ${TOMBSTONE_COLUMNS} from uniora.deleted_organizations
          where $1::timestamptz is null or (deleted_at, id) < ($1, $2)
          order by deleted_at desc, id desc
          limit $3`,
        [after?.at ?? null, after?.id ?? null, options.limit ?? null],
      );
      return result.rows.map(toTombstone);
    },
  };
}

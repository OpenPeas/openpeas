// What happens in scheduled jobs (release-unified-id section 5, two of the three alerts):
// Scheduled jobs run inside the process and on failure only log a warning without stopping the service, so they are also counted, and the alert rules (deploy/monitoring/alerts.yml) fire on the counter.
// One instance each at module level (jobs have no access to the AppMetrics instance); AppMetrics.render hands them out together when scraped.
import { Counter } from './registry.ts'

/** Failed scheduled jobs; kind holds only a fixed few names */
export type JobKind = 'sweepIds' | 'sweepRecoveries' | 'probeRecoveries'

export const jobFailures = new Counter(
  'pp_job_failures_total',
  'Times a scheduled job failed this round; kind says which: sweepIds (reclaiming unused short IDs etc.), sweepRecoveries (cleanup of ID recoveries), probeRecoveries (probing the original server during ID recovery)',
)

export const idClaimSurges = new Counter(
  'pp_id_claim_surge_total',
  'Times the "sudden surge in ID claims" alert fired: at least 20 in one hour and more than 5 times the previous 7-day hourly average (ids/sweep.ts)',
)

/** A scheduled job failed: count it, then log the warning as before */
export function jobFailed(kind: JobKind): void {
  jobFailures.inc({ kind })
}

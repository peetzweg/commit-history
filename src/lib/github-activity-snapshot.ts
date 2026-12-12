import type {
	GithubActivitySnapshot,
	GithubMonth,
	GithubSnapshotMonth,
} from "#/lib/github-history";

/**
 * Rows without `fetched_at` predate the column (df92195, 2026-08-01). Before a44f442
 * (2026-07-01) builds also stored the month in progress, and the first builds ran in late June
 * 2026, so only months from June 2026 on can hide a partial timestamp-less row. Older ones
 * were written long after their month closed.
 */
export const LEGACY_SETTLED_BEFORE = "2026-06-01";

export interface MonthRow extends GithubMonth {
	/** Users with a row for this month that was read after the month closed. */
	finalUsers: number;
}

export interface CreatedCount {
	/** First of the account-creation month (YYYY-MM-DD), or null when unknown. */
	month: string | null;
	users: number;
}

/**
 * Turns the aggregate query's outputs into the stored snapshot. Kept apart from the SQL so the
 * coverage arithmetic is unit-tested: a month's coverage is its final rows over the tracked users
 * whose account existed by then (unknown creation counts as always existing).
 */
export function buildGithubActivitySnapshot(input: {
	generatedAt: Date;
	trackedUsers: number;
	months: MonthRow[];
	created: CreatedCount[];
}): GithubActivitySnapshot {
	const months = [...input.months].sort((a, b) => a.date.localeCompare(b.date));
	const created = [...input.created].sort((a, b) =>
		(a.month ?? "").localeCompare(b.month ?? ""),
	);
	let existing = 0;
	let next = 0;
	const out: GithubSnapshotMonth[] = months.map((m) => {
		while (next < created.length && (created[next].month ?? "") <= m.date) {
			existing += created[next].users;
			next++;
		}
		return { ...m, expectedUsers: existing };
	});
	return {
		generatedAt: input.generatedAt.toISOString(),
		trackedUsers: input.trackedUsers,
		months: out,
	};
}

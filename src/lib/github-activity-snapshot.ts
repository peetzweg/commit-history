import type { GithubActivitySnapshot, GithubMonth } from "#/lib/github-history";

/** How many recent months carry a coverage count; anything older is long settled. */
export const COVERAGE_WINDOW_MONTHS = 12;

export interface FinalThroughCount {
	/** Newest month with final numbers for these users (YYYY-MM-DD), or null if none. */
	latestFinal: string | null;
	users: number;
}

/**
 * Turns the aggregate query's two outputs into the stored snapshot. Kept apart from the SQL so
 * the coverage arithmetic is unit-tested: a user counts as final through month M when their
 * newest final month is M or later.
 */
export function buildGithubActivitySnapshot(input: {
	generatedAt: Date;
	trackedUsers: number;
	months: GithubMonth[];
	finalThrough: FinalThroughCount[];
}): GithubActivitySnapshot {
	const months = [...input.months].sort((a, b) => a.date.localeCompare(b.date));
	const upToDate: Record<string, number> = {};
	for (const m of months.slice(-COVERAGE_WINDOW_MONTHS)) {
		upToDate[m.date] = input.finalThrough
			.filter((f) => f.latestFinal != null && f.latestFinal >= m.date)
			.reduce((sum, f) => sum + f.users, 0);
	}
	return {
		generatedAt: input.generatedAt.toISOString(),
		trackedUsers: input.trackedUsers,
		months,
		upToDate,
	};
}

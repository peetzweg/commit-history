import { createServerFn } from "@tanstack/react-start";
import type { CommitPoint } from "#/lib/github";

/** One calendar month's activity across every tracked GitHub user. */
export interface GithubMonth {
	date: string;
	commits: number;
	restricted: number;
	issues: number;
	pullRequests: number;
	reviews: number;
	repos: number;
}

/**
 * The precomputed site-wide aggregate (`src/content/data/github-activity.json`, written by
 * `scripts/snapshot-github-activity.ts`). Summing every stored month on request scans the whole
 * `monthly_commits` table (~100s on prod), which is why the live version was switched off in
 * August 2026. The snapshot keeps that scan out of the request path entirely.
 */
export interface GithubActivitySnapshot {
	/** ISO timestamp of the run. */
	generatedAt: string;
	/** Active (not suspended), fully built user profiles at snapshot time. */
	trackedUsers: number;
	/** Every stored month before the snapshot month, oldest first, including partial ones. */
	months: GithubMonth[];
	/**
	 * How many tracked users have final numbers for each recent month (keyed YYYY-MM-01). A user is
	 * final through month M once any month ≥ M was re-read after it closed; earlier months are
	 * settled. Months older than this window are treated as complete.
	 */
	upToDate: Record<string, number>;
}

export interface MonthCoverage {
	/** First of the month, YYYY-MM-DD. */
	month: string;
	/** Share of tracked users with final numbers for that month, 0..1. */
	share: number;
}

export interface GithubHistory {
	/** Cumulative monthly activity, cut at the last month with near-complete coverage. */
	points: CommitPoint[];
	trackedUsers: number;
	/** ISO date of the snapshot the page is built from. */
	snapshotAt: string;
	/** Newest month plotted, or null when nothing is complete yet. */
	completeThrough: string | null;
	/** The last plotted month and every newer, partially fetched month, oldest first. */
	coverage: MonthCoverage[];
}

/**
 * A month joins the chart only once this share of tracked users has final numbers for it.
 * Below that, a fresh month would read as a collapse that is really just missing data.
 */
export const COMPLETE_SHARE = 0.95;

/**
 * Adds cumulative values to aggregate monthly rows. Kept separate from the snapshot loading so
 * the public interface is easy to exercise and every chart receives the same `CommitPoint`
 * shape as an individual profile.
 */
export function cumulativeGithubPoints(months: GithubMonth[]): CommitPoint[] {
	let cumulative = 0;
	let restrictedCumulative = 0;
	return months.map((month) => {
		cumulative += month.commits;
		restrictedCumulative += month.restricted;
		return {
			date: month.date,
			commits: month.commits,
			cumulative,
			restricted: month.restricted,
			restrictedCumulative,
			issues: month.issues,
			pullRequests: month.pullRequests,
			reviews: month.reviews,
			repos: month.repos,
		};
	});
}

/** Shapes a snapshot for the charts: plot complete months, report coverage for the rest. */
export function summarizeGithubActivity(
	snapshot: GithubActivitySnapshot,
	minShare = COMPLETE_SHARE,
): GithubHistory {
	const share = (month: string) => {
		const accounts = snapshot.upToDate[month];
		if (accounts == null || snapshot.trackedUsers === 0) return 1;
		return accounts / snapshot.trackedUsers;
	};
	let cut = -1;
	for (let i = snapshot.months.length - 1; i >= 0; i--) {
		if (share(snapshot.months[i].date) >= minShare) {
			cut = i;
			break;
		}
	}
	const complete = snapshot.months.slice(0, cut + 1);
	const completeThrough = complete.at(-1)?.date ?? null;
	return {
		points: cumulativeGithubPoints(complete),
		trackedUsers: snapshot.trackedUsers,
		snapshotAt: snapshot.generatedAt.slice(0, 10),
		completeThrough,
		coverage: snapshot.months
			.slice(Math.max(cut, 0))
			.map((m) => ({ month: m.date, share: share(m.date) })),
	};
}

async function loadSnapshot(): Promise<GithubActivitySnapshot> {
	// Dynamic so the JSON stays out of the client bundle: this module is imported by routes.
	const mod = await import("#/content/data/github-activity.json");
	return mod.default as GithubActivitySnapshot;
}

/** Server-side accessor shared by the page loaders and the Open Graph renderer. */
export async function readGithubHistory(): Promise<GithubHistory> {
	return summarizeGithubActivity(await loadSnapshot());
}

/** Aggregate time series for the GitHub activity page and post. */
export const getGithubHistory = createServerFn({ method: "GET" }).handler(
	(): Promise<GithubHistory> => readGithubHistory(),
);

/** Just the headline number, so the homepage doesn't ship every month to the browser. */
export const getGithubTotal = createServerFn({ method: "GET" }).handler(
	async (): Promise<{ total: number }> => {
		const { points } = await readGithubHistory();
		const total = points.reduce(
			(sum, p) =>
				sum +
				p.commits +
				p.restricted +
				p.issues +
				p.pullRequests +
				p.reviews +
				p.repos,
			0,
		);
		return { total };
	},
);

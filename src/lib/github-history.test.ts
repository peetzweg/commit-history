import { describe, expect, it } from "vitest";
import { buildGithubActivitySnapshot } from "#/lib/github-activity-snapshot";
import {
	cumulativeGithubPoints,
	type GithubMonth,
	summarizeGithubActivity,
} from "#/lib/github-history";

const month = (date: string, commits = 1): GithubMonth => ({
	date,
	commits,
	restricted: 0,
	issues: 0,
	pullRequests: 0,
	reviews: 0,
	repos: 0,
});

describe("buildGithubActivitySnapshot", () => {
	it("counts a user as final through every month up to their newest final one", () => {
		const snapshot = buildGithubActivitySnapshot({
			generatedAt: new Date("2026-12-12T10:00:00Z"),
			trackedUsers: 10,
			months: [month("2026-10-01"), month("2026-08-01"), month("2026-09-01")],
			finalThrough: [
				{ latestFinal: "2026-10-01", users: 3 },
				{ latestFinal: "2026-09-01", users: 4 },
				{ latestFinal: "2026-08-01", users: 2 },
				{ latestFinal: null, users: 1 },
			],
		});
		expect(snapshot.months.map((m) => m.date)).toEqual([
			"2026-08-01",
			"2026-09-01",
			"2026-10-01",
		]);
		expect(snapshot.upToDate).toEqual({
			"2026-08-01": 9,
			"2026-09-01": 7,
			"2026-10-01": 3,
		});
		expect(snapshot.generatedAt).toBe("2026-12-12T10:00:00.000Z");
	});
});

describe("summarizeGithubActivity", () => {
	const snapshot = {
		generatedAt: "2026-12-12T10:00:00.000Z",
		trackedUsers: 100,
		months: [
			month("2026-06-01", 5),
			month("2026-07-01", 6),
			month("2026-08-01", 7),
			month("2026-09-01", 2),
			month("2026-10-01", 1),
		],
		upToDate: {
			"2026-07-01": 99,
			"2026-08-01": 96,
			"2026-09-01": 60,
			"2026-10-01": 20,
		},
	};

	it("plots only months most users have final numbers for", () => {
		const history = summarizeGithubActivity(snapshot);
		expect(history.points.map((p) => p.date)).toEqual([
			"2026-06-01",
			"2026-07-01",
			"2026-08-01",
		]);
		expect(history.points.at(-1)?.cumulative).toBe(18);
		expect(history.completeThrough).toBe("2026-08-01");
		expect(history.snapshotAt).toBe("2026-12-12");
	});

	it("reports the last plotted month and every partial month after it", () => {
		expect(summarizeGithubActivity(snapshot).coverage).toEqual([
			{ month: "2026-08-01", share: 0.96 },
			{ month: "2026-09-01", share: 0.6 },
			{ month: "2026-10-01", share: 0.2 },
		]);
	});

	it("treats months older than the coverage window as settled", () => {
		const history = summarizeGithubActivity({
			...snapshot,
			upToDate: { "2026-07-01": 10, "2026-08-01": 5 },
		});
		expect(history.completeThrough).toBe("2026-10-01");
	});

	it("plots nothing when no month is complete", () => {
		const history = summarizeGithubActivity({
			...snapshot,
			months: [month("2026-10-01")],
			upToDate: { "2026-10-01": 1 },
		});
		expect(history.points).toEqual([]);
		expect(history.completeThrough).toBeNull();
	});
});

describe("cumulativeGithubPoints", () => {
	it("accumulates each monthly metric without mixing public and private commits", () => {
		expect(
			cumulativeGithubPoints([
				{
					date: "2025-01-01",
					commits: 10,
					restricted: 2,
					issues: 3,
					pullRequests: 4,
					reviews: 5,
					repos: 1,
				},
				{
					date: "2025-02-01",
					commits: 7,
					restricted: 6,
					issues: 0,
					pullRequests: 2,
					reviews: 1,
					repos: 0,
				},
			]),
		).toEqual([
			{
				date: "2025-01-01",
				commits: 10,
				cumulative: 10,
				restricted: 2,
				restrictedCumulative: 2,
				issues: 3,
				pullRequests: 4,
				reviews: 5,
				repos: 1,
			},
			{
				date: "2025-02-01",
				commits: 7,
				cumulative: 17,
				restricted: 6,
				restrictedCumulative: 8,
				issues: 0,
				pullRequests: 2,
				reviews: 1,
				repos: 0,
			},
		]);
	});
});

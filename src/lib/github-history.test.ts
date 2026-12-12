import { describe, expect, it } from "vitest";
import { buildGithubActivitySnapshot } from "#/lib/github-activity-snapshot";
import {
	cumulativeGithubPoints,
	type GithubSnapshotMonth,
	summarizeGithubActivity,
} from "#/lib/github-history";

const sums = {
	restricted: 0,
	issues: 0,
	pullRequests: 0,
	reviews: 0,
	repos: 0,
};

const month = (
	date: string,
	finalUsers: number,
	expectedUsers = 100,
	commits = 1,
): GithubSnapshotMonth => ({
	date,
	commits,
	...sums,
	finalUsers,
	expectedUsers,
});

describe("buildGithubActivitySnapshot", () => {
	it("expects a month only from users whose account existed by then", () => {
		const snapshot = buildGithubActivitySnapshot({
			generatedAt: new Date("2026-12-12T10:00:00Z"),
			trackedUsers: 10,
			months: [
				{ date: "2026-10-01", commits: 1, ...sums, finalUsers: 3 },
				{ date: "2026-08-01", commits: 1, ...sums, finalUsers: 6 },
				{ date: "2026-09-01", commits: 1, ...sums, finalUsers: 5 },
			],
			created: [
				{ month: "2026-10-01", users: 2 },
				{ month: "2020-03-01", users: 5 },
				{ month: null, users: 1 },
				{ month: "2026-09-01", users: 1 },
				{ month: "2026-11-01", users: 1 },
			],
		});
		expect(
			snapshot.months.map((m) => [m.date, m.finalUsers, m.expectedUsers]),
		).toEqual([
			["2026-08-01", 6, 6],
			["2026-09-01", 5, 7],
			["2026-10-01", 3, 9],
		]);
		expect(snapshot.generatedAt).toBe("2026-12-12T10:00:00.000Z");
	});
});

describe("summarizeGithubActivity", () => {
	const snapshot = {
		generatedAt: "2026-12-12T10:00:00.000Z",
		trackedUsers: 100,
		months: [
			month("2026-06-01", 100, 100, 5),
			month("2026-07-01", 99, 100, 6),
			month("2026-08-01", 95, 100, 7),
			month("2026-09-01", 60, 100, 2),
			month("2026-10-01", 20, 100, 1),
		],
	};

	it("plots months up to the first one below the threshold (exactly 95% counts)", () => {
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
			{ month: "2026-08-01", share: 0.95 },
			{ month: "2026-09-01", share: 0.6 },
			{ month: "2026-10-01", share: 0.2 },
		]);
	});

	it("stops at an internal gap instead of plotting past it", () => {
		const history = summarizeGithubActivity({
			...snapshot,
			months: [
				month("2026-06-01", 100),
				month("2026-07-01", 80),
				month("2026-08-01", 100),
			],
		});
		expect(history.completeThrough).toBe("2026-06-01");
		expect(history.coverage.map((c) => c.month)).toEqual([
			"2026-06-01",
			"2026-07-01",
			"2026-08-01",
		]);
	});

	it("never treats an unmeasured month as complete", () => {
		const history = summarizeGithubActivity({
			...snapshot,
			months: [month("2026-06-01", 100), month("2026-07-01", 0, 0)],
		});
		expect(history.completeThrough).toBe("2026-06-01");
	});

	it("plots nothing when no month is complete", () => {
		const history = summarizeGithubActivity({
			...snapshot,
			months: [month("2026-10-01", 1)],
		});
		expect(history.points).toEqual([]);
		expect(history.completeThrough).toBeNull();
		expect(history.coverage).toEqual([{ month: "2026-10-01", share: 0.01 }]);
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

import { describe, expect, it } from "vitest";
import {
	developerCard,
	displayNameLines,
	githubCard,
	orgCard,
	renderSvg,
	trendDataUrl,
} from "#/lib/og-card";

function svg(values: readonly number[]) {
	const dataUrl = trendDataUrl(values);
	return Buffer.from(dataUrl.split(",")[1], "base64").toString("utf8");
}

describe("trendDataUrl", () => {
	it("renders a cumulative line from the supplied contribution windows", () => {
		const image = svg([0, 10, 0, 20]);
		expect(image).toContain('stroke="#16a34a"');
		expect(image).toContain('stroke-width="4"');
		expect(image).not.toContain('opacity="0.22"');
		expect(image).toContain("M8.0,312.0");
		expect(image).toContain("L552.0,8.0");
	});

	it("keeps the zero-history case intentionally flat instead of using a decorative curve", () => {
		const image = svg([]);
		expect(image).toContain("M8.0,312.0 L552.0,312.0");
		expect(image).not.toContain(" C ");
	});
});

describe("orgCard", () => {
	it("reserves the 25th grid cell for the remaining members", () => {
		const card = orgCard({
			login: "acme",
			name: "Acme",
			avatarDataUrl: null,
			place: null,
			commits: 1,
			memberAvatarDataUrls: Array.from({ length: 25 }, () => null),
			memberCount: 43,
		});
		const rendered = JSON.stringify(card);
		expect(rendered).toContain("+19");
		expect(rendered).not.toContain('"25"');
	});
});

describe("githubCard", () => {
	it("labels the aggregate scope, metric total, and uses its supplied live trend", () => {
		const card = githubCard({
			metricLabel: "public commits",
			total: 123_456,
			trackedUsers: 789,
			trendValues: [2, 3, 5],
		});
		const rendered = JSON.stringify(card);
		const visual = card.props.children as unknown as {
			props: { src: string };
		}[];
		const graphSvg = Buffer.from(
			visual[0].props.src.split(",")[1],
			"base64",
		).toString("utf8");
		expect(rendered).toContain("GitHub activity");
		expect(rendered).toContain("789 tracked users");
		expect(rendered).toContain("123,456");
		expect(rendered).toContain("public commits");
		expect(graphSvg).toContain("M8.0,251.2");
	});
});

describe("displayNameLines", () => {
	it("balances a long name across two title lines", () => {
		expect(displayNameLines("Apache Software Foundation")).toEqual([
			"Apache Software",
			"Foundation",
		]);
	});

	it("leaves short and single-word names on one line", () => {
		expect(displayNameLines("Apache")).toEqual(["Apache"]);
		expect(displayNameLines("AReallyLongSingleWordName")).toEqual([
			"AReallyLongSingleWordName",
		]);
	});
});

describe("renderSvg", () => {
	// A satori upgrade once switched its default to content-box: the frame's padding grew the
	// card past the canvas and every image (avatar, crown, trend) silently dropped out.
	it("keeps the frame on the canvas with its images", async () => {
		const svg = await renderSvg(
			developerCard({
				login: "octocat",
				name: "The Octocat",
				avatarDataUrl: null,
				rank: 1,
				amount: { value: 10, label: "public commits" },
				trendValues: [1, 2, 3],
			}),
		);
		expect(svg).toMatch(
			/<mask id="satori_om-id"[^>]*width="1200" height="630"/,
		);
		// The trend line and the wordmark's crown.
		expect(svg.match(/<image /g)?.length).toBe(2);
	});
});

describe("trendDataUrl with an in-progress month", () => {
	function svgWith(
		values: readonly number[],
		inProgress: Parameters<typeof trendDataUrl>[1],
	) {
		return Buffer.from(
			trendDataUrl(values, inProgress).split(",")[1],
			"base64",
		).toString("utf8");
	}

	it("continues the line dashed to month-to-date, then fainter to the projection", () => {
		// 20 months of 1 → history ends at 20; the scale tops out at the projection (20 + 20).
		const image = svgWith(Array(20).fill(1), {
			actual: 5,
			projected: 20,
			elapsed: 0.5,
		});
		expect(image).toContain('stroke-dasharray="9 7"');
		expect(image).toContain('stroke-opacity="0.45"');
		// History spans 8..512; the month-to-date marker sits halfway into the 40px slot after it.
		expect(image).toMatch(/<circle cx="532.0" cy="122.0"/);
		// The projection ends at the right edge, at the top of the scale.
		expect(image).toContain("L552.0,8.0");
	});

	it("never projects below what is already in", () => {
		const image = svgWith([10], { actual: 8, projected: 3, elapsed: 0.9 });
		expect(image).toContain("L552.0,8.0");
	});

	it("draws no projection without an in-progress month", () => {
		const image = svgWith([10, 10], null);
		expect(image).not.toContain("stroke-dasharray");
		expect(image).not.toContain("<circle");
	});
});

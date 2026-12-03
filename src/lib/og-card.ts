/**
 * Shared Open Graph card rendering — the satori + resvg building blocks behind every
 * 1200×630 share image, in the site's hand-drawn (xkcd font, star-history palette) style.
 *
 * Two consumers, one look:
 *   • scripts/generate-og.ts (build time) — the /metrics cards and the two leaderboard cards.
 *   • src/routes/og.$kind.$login.tsx (runtime) — per-developer / per-org cards.
 *
 * Deliberately fs-free: the font comes from the inlined `xkcdFontDataUrl` and the crown is
 * rebuilt from lib/crown constants, so this module runs unchanged inside the server bundle
 * (Netlify function / Coolify node output) where public/ assets aren't readable.
 */
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import {
	CROWN_ASPECT,
	CROWN_FILL,
	CROWN_PATH,
	CROWN_TRANSFORM,
	CROWN_VIEWBOX,
} from "#/lib/crown";
import { xkcdFontDataUrl } from "#/lib/xkcd-font";

// ── Palette: mirrors src/styles.css (star-history homage) ────────────────────
const FG = "#363636";
const MUTED = "#71717a";
const ACCENT = "#16a34a";
const CARD_BG = "#ffffff";

// The xkcd font, decoded from its data URL — no filesystem read, so it works at runtime.
const xkcdFont = Buffer.from(xkcdFontDataUrl.split(",")[1], "base64");

// The crown logo, rebuilt from the shared path constants (same mark as ChartAttribution),
// as a standalone SVG data URL satori can drop into an <img>.
const crownSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${CROWN_VIEWBOX}"><g transform="${CROWN_TRANSFORM}"><path fill="${CROWN_FILL}" d="${CROWN_PATH}"/></g></svg>`;
const crownDataUrl = `data:image/svg+xml;base64,${Buffer.from(crownSvg).toString("base64")}`;

// A gently rising, hand-drawn-ish cumulative curve — the site's visual signature —
// tucked behind the text in the accent green.
const curveSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="320" viewBox="0 0 560 320">
  <path d="M 8 304 C 120 300, 180 288, 240 258 C 300 228, 330 190, 390 138 C 450 86, 500 48, 552 16"
    fill="none" stroke="${ACCENT}" stroke-width="7" stroke-linecap="round" opacity="0.22"/>
</svg>`;
const curveDataUrl = `data:image/svg+xml;base64,${Buffer.from(curveSvg).toString("base64")}`;

/** The in-progress month for a trend, already reduced to the shown metric. */
export interface TrendInProgress {
	/** Month-to-date count. */
	actual: number;
	/** End-of-month projection. */
	projected: number;
	/** Fraction of the month elapsed when `actual` was read, 0–1. */
	elapsed: number;
}

/**
 * Narrowest the in-progress month may be drawn. A long history gives each month ~3px of the
 * 560px trend, which would hide the projection, so the card stretches the last slot (the page's
 * chart keeps a strict time axis; a thumbnail favors legibility).
 */
const MIN_IN_PROGRESS_WIDTH = 40;

/**
 * A deliberately minimal cumulative trend for the entity cards: one recognizable line, with no
 * axes, labels, or dots competing with the identity and rank. Values are per-window counts.
 * With `inProgress`, the current month continues it like the profile chart does: dashed to the
 * month-to-date value, then fainter to the projected month end.
 */
export function trendDataUrl(
	values: readonly number[],
	inProgress: TrendInProgress | null = null,
): string {
	if (values.length === 0) values = [0, 0];
	let running = 0;
	const cumulative = values.map((value) => (running += Math.max(0, value)));
	const last = cumulative[cumulative.length - 1];
	const ip = inProgress
		? {
				actual: last + Math.max(0, inProgress.actual),
				projected: last + Math.max(0, inProgress.projected, inProgress.actual),
				elapsed: Math.min(1, Math.max(0, inProgress.elapsed)),
			}
		: null;
	const max = Math.max(last, ip?.projected ?? 0, 1);
	const width = 560;
	const height = 320;
	const inset = 8;
	const span = width - inset * 2;
	// Horizontal room for the completed months; the in-progress month gets the rest.
	const ipWidth = ip
		? Math.max(MIN_IN_PROGRESS_WIDTH, span / cumulative.length)
		: 0;
	const historySpan = span - ipWidth;
	const x = (i: number) =>
		inset +
		(cumulative.length === 1
			? ip
				? 0
				: span / 2
			: (i / (cumulative.length - 1)) * historySpan);
	const y = (value: number) =>
		height - inset - (value / max) * (height - inset * 2);
	const point = (px: number, value: number) =>
		`${px.toFixed(1)},${y(value).toFixed(1)}`;
	const line = cumulative
		.map((value, i) => `${i === 0 ? "M" : "L"}${point(x(i), value)}`)
		.join(" ");
	let projection = "";
	if (ip) {
		const startX = x(cumulative.length - 1);
		const nowX = startX + ip.elapsed * ipWidth;
		const endX = startX + ipWidth;
		projection =
			`<path d="M${point(startX, last)} L${point(nowX, ip.actual)}" fill="none" stroke="${ACCENT}" stroke-width="4" stroke-dasharray="9 7" stroke-linecap="round"/>` +
			`<path d="M${point(nowX, ip.actual)} L${point(endX, ip.projected)}" fill="none" stroke="${ACCENT}" stroke-opacity="0.45" stroke-width="3.5" stroke-dasharray="3 7" stroke-linecap="round"/>` +
			`<circle cx="${nowX.toFixed(1)}" cy="${y(ip.actual).toFixed(1)}" r="5.5" fill="${CARD_BG}" stroke="${ACCENT}" stroke-width="3"/>`;
	}
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><path d="${line}" fill="none" stroke="${ACCENT}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>${projection}</svg>`;
	return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

/** The xkcd font covers basic latin only — fold typographic characters down to ASCII. */
export function asciiFold(text: string): string {
	return text
		.replaceAll(/[“”]/g, '"')
		.replaceAll(/[‘’]/g, "'")
		.replaceAll(/[—–]/g, "-")
		.replaceAll("…", "...");
}

/**
 * A display name we can actually render, or null. The xkcd font is ASCII-only, so a name with
 * out-of-range glyphs (accented / CJK) would print as tofu — in that case we fall back to the
 * login (always ASCII per GitHub's rules), handled by the callers.
 */
function renderableName(name: string | null | undefined): string | null {
	const candidate = name?.trim();
	if (!candidate) return null;
	const folded = asciiFold(candidate);
	// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ASCII-range guard.
	return /^[\x00-\x7F]+$/.test(folded) ? folded : null;
}

/** Split only long, multi-word display names into balanced title lines for the fixed OG header. */
export function displayNameLines(name: string): string[] {
	if (name.length <= 18) return [name];
	const words = name.split(/\s+/);
	if (words.length < 2) return [name];
	let best = 1;
	let bestWidth = Number.POSITIVE_INFINITY;
	for (let split = 1; split < words.length; split++) {
		const first = words.slice(0, split).join(" ").length;
		const second = words.slice(split).join(" ").length;
		const width = Math.max(first, second);
		if (width < bestWidth) {
			best = split;
			bestWidth = width;
		}
	}
	return [words.slice(0, best).join(" "), words.slice(best).join(" ")];
}

// ── Minimal element factory (satori accepts React-shaped plain objects) ──────
export type Child = OgNode | string;
export interface OgNode {
	type: string;
	props: Record<string, unknown>;
}
export function el(
	type: string,
	props: Record<string, unknown>,
	...children: Child[]
): OgNode {
	if (children.length > 0) {
		props = {
			...props,
			children: children.length === 1 ? children[0] : children,
		};
	}
	return { type, props };
}

/** Crown + "commit-history.com" wordmark, sized to `fontSize`. The site's signature lockup. */
function wordmark(fontSize: number): OgNode {
	const crownH = Math.round(fontSize * 1.05);
	const crownW = Math.round(crownH * CROWN_ASPECT);
	return el(
		"div",
		{ style: { display: "flex", alignItems: "center", gap: 14 } },
		el("img", { src: crownDataUrl, width: crownW, height: crownH }),
		el(
			"div",
			{ style: { display: "flex", fontSize, color: FG } },
			"commit-history.com",
		),
	);
}

/** The outer 1200×630 frame every card shares. */
function frame(visual: OgNode, ...children: Child[]): OgNode {
	return el(
		"div",
		{
			style: {
				width: 1200,
				height: 630,
				// Newer satori (0.64) sizes boxes as content-box: without this the padding
				// grows the frame past the canvas and pushes the footer and every image out of it.
				boxSizing: "border-box",
				display: "flex",
				flexDirection: "column",
				backgroundColor: CARD_BG,
				padding: 72,
				fontFamily: "xkcd",
				position: "relative",
			},
		},
		visual,
		...children,
	);
}

function trendVisual(
	values: readonly number[],
	inProgress: TrendInProgress | null = null,
): OgNode {
	return el("img", {
		src: trendDataUrl(values, inProgress),
		width: 560,
		height: 320,
		style: { position: "absolute", right: 48, bottom: 40 },
	});
}

const MAX_MEMBER_AVATARS = 25;

/** A compact, capped roster of the public members we already have on the org record. */
function memberGrid(
	avatarDataUrls: readonly (string | null)[],
	memberCount: number,
): OgNode {
	const hasOverflow = memberCount > MAX_MEMBER_AVATARS;
	const shown = avatarDataUrls.slice(
		0,
		hasOverflow ? MAX_MEMBER_AVATARS - 1 : MAX_MEMBER_AVATARS,
	);
	const cells: OgNode[] = shown.map((src, index) =>
		src
			? el("img", {
					src,
					width: 60,
					height: 60,
					style: { borderRadius: 30, objectFit: "cover" },
				})
			: el(
					"div",
					{
						style: {
							display: "flex",
							width: 60,
							height: 60,
							borderRadius: 30,
							backgroundColor: "#e4e4e7",
							alignItems: "center",
							justifyContent: "center",
							fontSize: 24,
							color: MUTED,
						},
					},
					String(index + 1),
				),
	);
	if (hasOverflow) {
		cells.push(
			el(
				"div",
				{
					style: {
						display: "flex",
						width: 60,
						height: 60,
						borderRadius: 30,
						backgroundColor: "#e4e4e7",
						alignItems: "center",
						justifyContent: "center",
						fontSize: 21,
						color: FG,
					},
				},
				`+${memberCount - (MAX_MEMBER_AVATARS - 1)}`,
			),
		);
	}
	return el(
		"div",
		{
			style: {
				display: "flex",
				flexWrap: "wrap",
				width: 356,
				height: 320,
				gap: 14,
				alignContent: "center",
				justifyContent: "center",
				position: "absolute",
				right: 96,
				bottom: 40,
			},
		},
		...cells,
	);
}

/** Circular (user) or rounded-square (org) avatar, or a monogram placeholder when missing. */
function avatarBlock(
	avatarDataUrl: string | null,
	login: string,
	shape: "circle" | "square",
): OgNode {
	const size = 200;
	const radius = shape === "circle" ? size / 2 : 36;
	if (avatarDataUrl) {
		return el("img", {
			src: avatarDataUrl,
			width: size,
			height: size,
			style: { borderRadius: radius, objectFit: "cover" },
		});
	}
	return el(
		"div",
		{
			style: {
				display: "flex",
				width: size,
				height: size,
				borderRadius: radius,
				backgroundColor: "#e4e4e7",
				alignItems: "center",
				justifyContent: "center",
				fontSize: 96,
				color: MUTED,
			},
		},
		(login[0] ?? "?").toUpperCase(),
	);
}

/** name + @login header block, folding an unrenderable name down to the login. */
function identityBlock(name: string | null | undefined, login: string): OgNode {
	const display = renderableName(name);
	const heading = display ?? `@${login}`;
	const children: Child[] = (
		display ? displayNameLines(display) : [heading]
	).map((line) =>
		el(
			"div",
			{ style: { display: "flex", fontSize: 72, color: FG, lineHeight: 1.1 } },
			line,
		),
	);
	if (display) {
		children.push(
			el(
				"div",
				{
					style: { display: "flex", fontSize: 34, color: MUTED, marginTop: 8 },
				},
				`@${login}`,
			),
		);
	}
	return el(
		"div",
		{ style: { display: "flex", flexDirection: "column" } },
		...children,
	);
}

/**
 * The shared stat block, identical on both cards: a big standalone leaderboard rank ("#65")
 * as the headline, with the metric's raw amount + label beneath it ("35,742 public commits").
 * Either line is omitted when its value is absent.
 */
function statBlock(
	rank: number | null,
	amount: { value: number; label: string } | null,
): OgNode {
	const lines: Child[] = [];
	if (rank != null) {
		lines.push(
			el(
				"div",
				{ style: { display: "flex", fontSize: 72, color: FG, lineHeight: 1 } },
				// No thousands separators on the rank — "#1911", not "#1,911".
				`#${rank}`,
			),
		);
	}
	if (amount) {
		lines.push(
			el(
				"div",
				{
					style: { display: "flex", fontSize: 40, color: MUTED, marginTop: 16 },
				},
				`${amount.value.toLocaleString("en-US")} ${amount.label}`,
			),
		);
	}
	return el(
		"div",
		{ style: { display: "flex", flexDirection: "column" } },
		...lines,
	);
}

/** Avatar + identity header, then the stat block, then the wordmark — the shared entity layout. */
function entityCard(
	shape: "circle" | "square",
	login: string,
	name: string | null,
	avatarDataUrl: string | null,
	rank: number | null,
	amount: { value: number; label: string } | null,
	visual: OgNode,
): OgNode {
	return frame(
		visual,
		el(
			"div",
			{ style: { display: "flex", alignItems: "center", gap: 44 } },
			avatarBlock(avatarDataUrl, login, shape),
			identityBlock(name, login),
		),
		el(
			"div",
			{ style: { display: "flex", marginTop: "auto", marginBottom: 40 } },
			statBlock(rank, amount),
		),
		wordmark(32),
	);
}

// ── Public card builders ─────────────────────────────────────────────────────

export interface DeveloperCardInput {
	login: string;
	name: string | null;
	avatarDataUrl: string | null;
	/** Leaderboard place in the shown metric (the big "#65" headline); null → omitted. */
	rank: number | null;
	/** The metric's amount, e.g. { value: 35742, label: "public commits" }. */
	amount: { value: number; label: string } | null;
	/** Per-month counts for the selected profile metric. */
	trendValues: readonly number[];
	/** The current month so far and its projection, drawn past the completed months. */
	inProgress?: TrendInProgress | null;
}

export function developerCard(input: DeveloperCardInput): OgNode {
	return entityCard(
		"circle",
		input.login,
		input.name,
		input.avatarDataUrl,
		input.rank,
		input.amount,
		trendVisual(input.trendValues, input.inProgress),
	);
}

export interface GithubCardInput {
	/** Metric noun, e.g. "public commits". */
	metricLabel: string;
	/** Cumulative total for the shown metric. */
	total: number;
	/** Number of tracked users represented by the chart. */
	trackedUsers: number;
	/** Aggregate per-month values for the shown metric. */
	trendValues: readonly number[];
}

/**
 * Live aggregate card for /-/github. It deliberately shares the user card's cumulative trend,
 * hand-drawn font, and green accent, while replacing person/rank identity with dataset scope.
 */
export function githubCard(input: GithubCardInput): OgNode {
	return frame(
		trendVisual(input.trendValues),
		wordmark(32),
		el(
			"div",
			{
				style: {
					display: "flex",
					flexDirection: "column",
					marginTop: "auto",
					marginBottom: "auto",
					maxWidth: 620,
				},
			},
			el(
				"div",
				{
					style: { display: "flex", fontSize: 72, lineHeight: 1.1, color: FG },
				},
				"GitHub activity",
			),
			el(
				"div",
				{
					style: {
						display: "flex",
						marginTop: 22,
						fontSize: 32,
						lineHeight: 1.35,
						color: MUTED,
					},
				},
				`${input.trackedUsers.toLocaleString()} tracked users`,
			),
		),
		el(
			"div",
			{ style: { display: "flex", flexDirection: "column" } },
			el(
				"div",
				{ style: { display: "flex", fontSize: 52, lineHeight: 1, color: FG } },
				input.total.toLocaleString(),
			),
			el(
				"div",
				{
					style: { display: "flex", marginTop: 10, fontSize: 28, color: MUTED },
				},
				asciiFold(input.metricLabel),
			),
		),
	);
}

export interface OrgCardInput {
	login: string;
	name: string | null;
	avatarDataUrl: string | null;
	/** Current place on the organization leaderboard; null → line omitted. */
	place: number | null;
	/** The org's total commits (what the board ranks by); null/0 → line omitted. */
	commits: number | null;
	/** Avatar data URLs for the public members currently shown on the organization page. */
	memberAvatarDataUrls: readonly (string | null)[];
	/** Number of public members represented by `memberAvatarDataUrls`. */
	memberCount: number;
}

export function orgCard(input: OrgCardInput): OgNode {
	return entityCard(
		"square",
		input.login,
		input.name,
		input.avatarDataUrl,
		input.place,
		input.commits ? { value: input.commits, label: "commits" } : null,
		memberGrid(input.memberAvatarDataUrls, input.memberCount),
	);
}

/** The static leaderboard cards — fixed content, chosen by `?kind` on the home route. */
export function boardCard(kind: "user" | "org"): OgNode {
	const title =
		kind === "org" ? "Organization leaderboard" : "Developer leaderboard";
	const subtitle =
		kind === "org"
			? "GitHub organizations ranked by their members' lifetime commits."
			: "GitHub developers ranked by their lifetime commits.";
	return frame(
		el("img", {
			src: curveDataUrl,
			width: 560,
			height: 320,
			style: { position: "absolute", right: 48, bottom: 40 },
		}),
		el(
			"div",
			{ style: { display: "flex", alignItems: "center", gap: 20 } },
			wordmark(32),
		),
		el(
			"div",
			{
				style: {
					display: "flex",
					flexDirection: "column",
					marginTop: "auto",
					marginBottom: "auto",
					maxWidth: 980,
				},
			},
			el(
				"div",
				{
					style: { display: "flex", fontSize: 84, lineHeight: 1.1, color: FG },
				},
				title,
			),
			el(
				"div",
				{
					style: {
						display: "flex",
						marginTop: 28,
						fontSize: 32,
						lineHeight: 1.4,
						color: MUTED,
						maxWidth: 860,
					},
				},
				subtitle,
			),
		),
		el("div", {
			style: {
				display: "flex",
				width: 260,
				height: 7,
				borderRadius: 4,
				backgroundColor: ACCENT,
			},
		}),
	);
}

/**
 * Card for editorial pages (metric explainers, the sponsoring pitch) — a section kicker
 * next to the wordmark, then title + description.
 */
export function contentCard(
	kicker: string,
	title: string,
	description: string,
): OgNode {
	return frame(
		el("img", {
			src: curveDataUrl,
			width: 560,
			height: 320,
			style: { position: "absolute", right: 48, bottom: 40 },
		}),
		el(
			"div",
			{ style: { display: "flex", alignItems: "center", gap: 20 } },
			wordmark(32),
			el(
				"div",
				{ style: { display: "flex", fontSize: 32, color: MUTED } },
				kicker,
			),
		),
		el(
			"div",
			{
				style: {
					display: "flex",
					flexDirection: "column",
					marginTop: "auto",
					marginBottom: "auto",
					maxWidth: 980,
				},
			},
			el(
				"div",
				{
					style: { display: "flex", fontSize: 68, lineHeight: 1.15, color: FG },
				},
				asciiFold(title),
			),
			el(
				"div",
				{
					style: {
						display: "flex",
						marginTop: 28,
						fontSize: 30,
						lineHeight: 1.4,
						color: MUTED,
						maxWidth: 860,
					},
				},
				asciiFold(description),
			),
		),
		el("div", {
			style: {
				display: "flex",
				width: 260,
				height: 7,
				borderRadius: 4,
				backgroundColor: ACCENT,
			},
		}),
	);
}

/**
 * Cache policy for the dynamic cards. Browsers keep a card for an hour; the Cloudflare edge for a
 * day, then serves the stale copy for up to a week while it re-renders in the background. A day
 * matches how fast the card's data moves: month-to-date counts are re-read at most every 12h
 * (CURRENT_MONTH_STALE_MS) and ranks shift slowly. Unfurlers (X, Slack) keep their own copy for
 * days regardless, so a longer edge TTL would only make the projection staler, not save renders.
 * Cloudflare caches these extensionless paths only because a Cache Rule makes /og/* eligible;
 * the TTLs themselves come from this header.
 */
export const OG_CACHE_CONTROL =
	"public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";

/**
 * Where a card with nothing to draw redirects: the static site card. Absolute and on the canonical
 * origin, since `request.url` reads as http:// behind the proxy and cost scrapers an extra hop.
 */
export const OG_FALLBACK_LOCATION = "https://commit-history.com/og.png";

/** Lay a card node out as a 1200×630 SVG (the step satori owns, so it is what tests pin). */
export function renderSvg(node: OgNode): Promise<string> {
	return satori(node as unknown as Parameters<typeof satori>[0], {
		width: 1200,
		height: 630,
		fonts: [{ name: "xkcd", data: xkcdFont, weight: 400, style: "normal" }],
	});
}

/** Render a card node to a 1200×630 PNG. */
export async function renderPng(node: OgNode): Promise<Buffer> {
	// satori already turned all text into paths, so resvg needs no fonts: skipping the system
	// font scan saves ~1s on the first render after a cold start.
	return Buffer.from(
		new Resvg(await renderSvg(node), { font: { loadSystemFonts: false } })
			.render()
			.asPng(),
	);
}

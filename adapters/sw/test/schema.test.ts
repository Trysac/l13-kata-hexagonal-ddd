// The browser-safe validator of the sw adapter against Ajv (packages/shared/src/http.ts, the one
// adapters/rest uses): same verdict and same `{ pointer, detail }` list for every request schema.
import { describe, expect, it } from "vitest";
import { validateBody } from "#shared/http.ts";
import { validate, type Issue } from "#adapters/sw/schema.ts";

const ajvIssues = (ref: string, body: unknown): Issue[] => {
  try {
    validateBody(ref, body);
    return [];
  } catch (e) {
    return (e as { errors?: Issue[] }).errors ?? [];
  }
};
const sorted = (issues: Issue[]) =>
  issues.map((i) => `${i.pointer} ${i.detail}`).sort((a, b) => a.localeCompare(b));

const JAM = {
  slug: "my-jam",
  title: "My jam",
  theme: "Worlds",
  timeZone: "Europe/Madrid",
  criteria: [{ key: "fun", name: "Fun", weight: 2 }],
  schedule: {
    startsAt: "2027-04-01T00:00:00Z",
    submissionDeadline: "2027-04-03T00:00:00+02:00",
    judgingEndsAt: "2027-04-05T10:00:00.5Z",
  },
};

const CASES: [string, unknown[]][] = [
  [
    "auth.schema.json#/$defs/DemoTokenRequest",
    [
      { role: "judge", handle: "a-judge", judgeType: "guest" },
      {},
      { role: "participant" },
      { role: "admin", handle: "bobby" },
      { role: 5, handle: "Bobby" },
      { role: "judge", handle: "ab", judgeType: "boss", extra: true },
      [],
      null,
      "text",
    ],
  ],
  [
    "jam-requests.schema.json#/$defs/CreateJam",
    [
      JAM,
      {},
      {
        ...JAM,
        maxTeamSize: 11,
        graceMinutes: 1.5,
        aiPolicy: "maybe",
        judgeWeights: { staff: 2 },
        aiUsageCriterion: { enabled: "yes", weight: 0 },
      },
      { ...JAM, criteria: [] },
      { ...JAM, criteria: Array.from({ length: 9 }, () => JAM.criteria[0]) },
      { ...JAM, criteria: [{ key: "Fun!", name: "", weight: 11, x: 1 }] },
      {
        ...JAM,
        schedule: {
          startsAt: "2027-02-30T00:00:00Z",
          submissionDeadline: "2027-04-03 00:00:00",
          judgingEndsAt: "tomorrow",
        },
      },
      { ...JAM, schedule: { startsAt: "2028-02-29T23:59:60Z" } },
      { ...JAM, title: "ñ".repeat(121), theme: "🎮" },
    ],
  ],
  [
    "jam-requests.schema.json#/$defs/PhaseTransition",
    [{ to: "running" }, { to: "done" }, { to: "running", why: "x" }],
  ],
  [
    "jam-requests.schema.json#/$defs/DeadlineExtension",
    [
      { extendBy: { hours: 2 }, reason: "power cut" },
      { extendBy: {}, reason: "power cut" },
      { extendBy: { days: 0, hours: 0 }, reason: "no" },
      { extendBy: { days: 31, weeks: 1 }, reason: 3 },
    ],
  ],
  [
    "webhook.schema.json#/$defs/CreateWebhook",
    [
      { url: "https://hooks.example.test/in", eventTypes: ["dev.katajam.jams.JamScheduled.v1"] },
      { url: "http://hooks.example.test/in", eventTypes: [] },
      { url: "https://exa mple.test", eventTypes: ["nope"], secret: "short" },
      { url: "not a uri", eventTypes: "dev.katajam.jams.JamScheduled.v1" },
    ],
  ],
  ["team.schema.json#/$defs/CreateTeam", [{ name: "Team A" }, { name: "A" }, { name: 3 }, {}]],
  [
    "team.schema.json#/$defs/AddMember",
    [{ participantId: "usr_abc" }, { participantId: "bad id" }, { participantId: null }],
  ],
  [
    "submission.schema.json#/$defs/PutSubmission",
    [
      {
        title: "Tiny game",
        buildUrl: "https://a.example.test/b",
        sourceUrl: "https://a.example.test/s",
        aiDeclaration: { used: true, tools: ["x"], notes: "n" },
      },
      { title: "Tg", buildUrl: "ftp://a", sourceUrl: "https://a.example.test/s" },
      {
        title: "Tiny game",
        buildUrl: "https://a.example.test/b",
        sourceUrl: "https://a.example.test/s",
        aiDeclaration: { used: "no", tools: Array.from({ length: 11 }, () => "") },
      },
    ],
  ],
  [
    "rating.schema.json#/$defs/PutRating",
    [
      { scores: { fun: 5, graphics: 1 } },
      { scores: {} },
      { scores: { Fun: 6, x: 0, graphics: 2.5 } },
      { scores: [] },
    ],
  ],
  [
    "rating.schema.json#/$defs/DeclareConflict",
    [
      { submissionId: "sub_1", reason: "my cousin" },
      { submissionId: 7 },
      { reason: "x".repeat(201) },
    ],
  ],
];

describe("adapters/sw/schema.ts matches Ajv on every request schema", () => {
  for (const [ref, bodies] of CASES)
    it.each(bodies.map((b, i) => [i, b]))(`${ref} case %i`, (_i, body) => {
      expect(sorted(validate(ref, body))).toEqual(sorted(ajvIssues(ref, body)));
    });

  it("accepts the valid case of every schema and rejects every other one", () => {
    for (const [ref, bodies] of CASES) {
      expect(validate(ref, bodies[0]), ref).toEqual([]);
      for (const b of bodies.slice(1)) expect(validate(ref, b).length, ref).toBeGreaterThan(0);
    }
  });

  it("refuses an unbundled schema instead of passing the body unchecked", () => {
    expect(() => validate("events.schema.json", {})).toThrow(/not bundled/);
  });
});

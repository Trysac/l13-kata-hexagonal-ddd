// The verdict of the first-vote race in scripts/load.ts: a run that kept one rating but answered 500 to
// the other 49 requests is not exact.
import { describe, expect, it } from "vitest";
import { raceExact, tally } from "../scripts/lib/race.ts";

describe("first-vote race verdict", () => {
  it("counts the answers per status", () => {
    expect(tally([201, 409, 409])).toEqual({ "201": 1, "409": 2 });
  });
  it("needs one stored rating in every run", () => {
    const good = { stored: 1, statuses: { "201": 1, "409": 49 } };
    expect(raceExact([good, good])).toBe(true);
    expect(raceExact([good, { stored: 2, statuses: { "201": 2 } }])).toBe(false);
    expect(raceExact([])).toBe(false);
  });
  it("needs zero server errors", () => {
    expect(raceExact([{ stored: 1, statuses: { "201": 1, "500": 49 } }])).toBe(false);
    expect(raceExact([{ stored: 1, statuses: { "200": 49, "503": 1 } }])).toBe(false);
  });
});

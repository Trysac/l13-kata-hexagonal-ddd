// ResultSheet aggregate (I7, I8): computed once when the jam enters `results`, never recalculated.
import { AggregateRoot } from "../shared/domain.ts";
import type { Jam } from "../jams/jam.ts";
import { computeResults, type FinalEntry, type ScoringSubmission } from "./scoring.ts";

export interface ResultSheetState {
  jamId: string;
  publishedAt: Temporal.Instant;
  entries: FinalEntry[];
  version: number;
}

export class ResultSheet extends AggregateRoot {
  private readonly s: ResultSheetState;

  private constructor(state: ResultSheetState) {
    super(state.version);
    this.s = state;
  }

  static rehydrate(state: ResultSheetState): ResultSheet {
    return new ResultSheet(state);
  }

  static publish(jam: Jam, submissions: ScoringSubmission[], at: Temporal.Instant): ResultSheet {
    const { criteria, minRatings } = jam.state;
    const entries = computeResults(criteria, minRatings, submissions);
    const sheet = new ResultSheet({ jamId: jam.id, publishedAt: at, entries, version: 0 });
    const ranked = entries.filter((e) => e.ranked);
    sheet.record({
      context: "results",
      name: "ResultsPublished",
      subject: jam.id,
      data: {
        jamId: jam.id,
        slug: jam.slug,
        publishedAt: at.round({ smallestUnit: "second", roundingMode: "floor" }).toString(),
        rankedCount: ranked.length,
        unrankedCount: entries.length - ranked.length,
        winnerSubmissionId: ranked[0]?.submissionId ?? null,
      },
      at,
    });
    return sheet;
  }

  get state(): Readonly<ResultSheetState> {
    return this.s;
  }
}

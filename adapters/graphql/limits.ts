// Validation rules of the GraphQL adapter (ADR-0005): depth limit 6 and cost limit 1,000, written
// on graphql-js instead of GraphQL Armor (sheet §4 alternative) so no plugin pins the Yoga version.
//
// Depth: the longest chain of fields in the operation (fragments are inlined).
// Cost: every field costs 1; a connection field (`jams`, `submissions`) multiplies the cost of its
// selection by `first` (the SDL default 20 when absent, the maximum 100 when it comes from a
// variable). Introspection fields (`__schema`, `__type`, `__typename`) are exempt; introspection
// itself is disabled outside test mode with graphql-js NoSchemaIntrospectionCustomRule. The value is
// saturated at limit + 1, so the error states only that the limit was exceeded.
import {
  GraphQLError,
  Kind,
  type ASTVisitor,
  type FieldNode,
  type SelectionSetNode,
  type ValidationContext,
} from "graphql";

export const MAX_DEPTH = 6;
export const MAX_COST = 1000;
export const DEFAULT_FIRST = 20;
export const MAX_FIRST = 100;
/** Parser token limit (graphql-js `maxTokens`): bounds the work before validation starts. */
export const MAX_TOKENS = 2000;
const CONNECTIONS = new Set(["jams", "submissions"]);

function multiplier(field: FieldNode): number {
  if (!CONNECTIONS.has(field.name.value)) return 1;
  const arg = field.arguments?.find((a) => a.name.value === "first");
  if (!arg) return DEFAULT_FIRST;
  if (arg.value.kind === Kind.INT) return Math.min(Math.max(Number(arg.value.value), 0), MAX_FIRST);
  return MAX_FIRST; // a variable: assume the worst case
}

/**
 * Folds the fields of a selection set, inlining fragments. Linear in the document (security
 * review M1): each fragment is measured once and memoized, and the walk saturates at `limit + 1`
 * and stops there, so a doubling chain of fragment spreads cannot make validation exponential.
 * A fragment cycle stops the walk (NoFragmentCyclesRule reports it).
 */
function fold(
  ctx: ValidationContext,
  set: SelectionSetNode,
  field: (f: FieldNode, inner: number) => number,
  join: (a: number, b: number) => number,
  limit: number,
): number {
  const over = limit + 1;
  const memo = new Map<string, number>();
  const walk = (s: SelectionSetNode, seen: ReadonlySet<string>): number => {
    let acc = 0;
    for (const sel of s.selections) {
      let value: number;
      if (sel.kind === Kind.FIELD) {
        if (sel.name.value.startsWith("__")) continue;
        value = field(sel, sel.selectionSet ? walk(sel.selectionSet, seen) : 0);
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        value = walk(sel.selectionSet, seen);
      } else {
        const name = sel.name.value;
        const frag = ctx.getFragment(name);
        if (!frag || seen.has(name)) continue;
        const known = memo.get(name);
        value = known ?? walk(frag.selectionSet, new Set(seen).add(name));
        if (known === undefined) memo.set(name, value);
      }
      acc = Math.min(join(acc, value), over);
      if (acc >= over) return over;
    }
    return acc;
  };
  return walk(set, new Set());
}

/** Depth of a selection set, saturated at `limit + 1`. */
export const depthOf = (ctx: ValidationContext, set: SelectionSetNode, limit = MAX_DEPTH) =>
  fold(ctx, set, (_f, inner) => 1 + inner, Math.max, limit);
/** Cost of a selection set, saturated at `limit + 1`. */
export const costOf = (ctx: ValidationContext, set: SelectionSetNode, limit = MAX_COST) =>
  fold(
    ctx,
    set,
    (f, inner) => 1 + multiplier(f) * inner,
    (a, b) => a + b,
    limit,
  );

function limitRule(
  measure: "depth" | "cost",
  of: (ctx: ValidationContext, set: SelectionSetNode, limit: number) => number,
  limit: number,
  code: string,
): (ctx: ValidationContext) => ASTVisitor {
  return (ctx) => ({
    OperationDefinition(op) {
      const value = of(ctx, op.selectionSet, limit);
      if (value > limit)
        ctx.reportError(
          new GraphQLError(`query ${measure} exceeds the limit of ${limit}`, {
            nodes: [op],
            extensions: { code, limit },
          }),
        );
    },
  });
}

export const depthLimitRule = limitRule("depth", depthOf, MAX_DEPTH, "query-too-deep");
export const costLimitRule = limitRule("cost", costOf, MAX_COST, "query-too-costly");

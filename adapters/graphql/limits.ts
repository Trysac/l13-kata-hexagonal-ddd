// Validation rules of the GraphQL adapter (ADR-0005): depth limit 6 and cost limit 1,000, written
// on graphql-js instead of GraphQL Armor (sheet §4 alternative) so no plugin pins the Yoga version.
//
// Depth: the longest chain of fields in the operation (fragments are inlined).
// Cost: every field costs 1; a connection field (`jams`, `submissions`) multiplies the cost of its
// selection by `first` (the SDL default 20 when absent, the maximum 100 when it comes from a
// variable). Introspection fields (`__schema`, `__type`, `__typename`) are exempt; introspection
// itself is disabled outside test mode with graphql-js NoSchemaIntrospectionCustomRule.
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
const CONNECTIONS = new Set(["jams", "submissions"]);

function multiplier(field: FieldNode): number {
  if (!CONNECTIONS.has(field.name.value)) return 1;
  const arg = field.arguments?.find((a) => a.name.value === "first");
  if (!arg) return DEFAULT_FIRST;
  if (arg.value.kind === Kind.INT) return Math.min(Math.max(Number(arg.value.value), 0), MAX_FIRST);
  return MAX_FIRST; // a variable: assume the worst case
}

/** Folds the fields of a selection set, inlining fragments (a fragment cycle stops the walk). */
function fold(
  ctx: ValidationContext,
  set: SelectionSetNode,
  field: (f: FieldNode, inner: number) => number,
  join: (a: number, b: number) => number,
  seen: ReadonlySet<string> = new Set(),
): number {
  let acc = 0;
  for (const sel of set.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value.startsWith("__")) continue;
      const inner = sel.selectionSet ? fold(ctx, sel.selectionSet, field, join, seen) : 0;
      acc = join(acc, field(sel, inner));
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      acc = join(acc, fold(ctx, sel.selectionSet, field, join, seen));
    } else {
      const frag = ctx.getFragment(sel.name.value);
      if (!frag || seen.has(sel.name.value)) continue; // cycles: NoFragmentCyclesRule reports them
      acc = join(acc, fold(ctx, frag.selectionSet, field, join, new Set(seen).add(sel.name.value)));
    }
  }
  return acc;
}

export const depthOf = (ctx: ValidationContext, set: SelectionSetNode) =>
  fold(ctx, set, (_f, inner) => 1 + inner, Math.max);
export const costOf = (ctx: ValidationContext, set: SelectionSetNode) =>
  fold(
    ctx,
    set,
    (f, inner) => 1 + multiplier(f) * inner,
    (a, b) => a + b,
  );

function limitRule(
  measure: "depth" | "cost",
  of: (ctx: ValidationContext, set: SelectionSetNode) => number,
  limit: number,
  code: string,
): (ctx: ValidationContext) => ASTVisitor {
  return (ctx) => ({
    OperationDefinition(op) {
      const value = of(ctx, op.selectionSet);
      if (value > limit)
        ctx.reportError(
          new GraphQLError(`query ${measure} ${value} exceeds the limit of ${limit}`, {
            nodes: [op],
            extensions: { code, [measure]: value, limit },
          }),
        );
    },
  });
}

export const depthLimitRule = limitRule("depth", depthOf, MAX_DEPTH, "query-too-deep");
export const costLimitRule = limitRule("cost", costOf, MAX_COST, "query-too-costly");

// POST /graphql through the composition root: the chassis authenticates the Bearer token, echoes
// the request id and answers GraphQL errors with the spec codes, on both stores.
import { afterAll, describe, expect, it } from "vitest";
import { createServer } from "../apps/server/main.ts";

for (const store of ["memory", "pglite"] as const) {
  describe(`POST /graphql (${store})`, async () => {
    const server = await createServer({ testMode: true, store });
    afterAll(() => server.close());
    const app = server.app;
    const post = (body: object, headers: Record<string, string> = {}) =>
      app.inject({
        method: "POST",
        url: "/graphql",
        headers: { "content-type": "application/json", ...headers },
        payload: JSON.stringify(body),
      });

    it("answers queries anonymously and mutations only with a valid Bearer token", async () => {
      const anon = await post(
        { query: "{ jams { edges { node { slug } } pageInfo { hasNextPage } } }" },
        { "x-request-id": "req-graphql-1" },
      );
      expect(anon.statusCode).toBe(200);
      expect(anon.headers["x-request-id"]).toBe("req-graphql-1");
      expect(anon.json()).toEqual({
        data: { jams: { edges: [], pageInfo: { hasNextPage: false } } },
      });

      const mutation = { query: 'mutation { withdrawRating(submissionId: "sub_missing") }' };
      expect((await post(mutation)).json().errors[0].extensions.code).toBe("unauthorized");

      const token = await app.inject({
        method: "POST",
        url: "/api/v1/auth/demo-token",
        headers: { "content-type": "application/json" },
        payload: JSON.stringify({ role: "judge", handle: "jude" }),
      });
      const auth = { authorization: `Bearer ${token.json().accessToken}` };
      expect((await post(mutation, auth)).json().errors[0].extensions.code).toBe("not-found");
      expect(
        (await post(mutation, { authorization: "Bearer forged" })).json().errors[0].extensions.code,
      ).toBe("unauthorized");
    });

    it("rejects malformed requests with GraphQL errors, not 500s", async () => {
      const res = await post({ query: "{ jam(slug: " });
      expect(res.statusCode).toBe(400);
      expect(res.json().errors[0].message).toMatch(/Syntax Error/);
    });
  });
}

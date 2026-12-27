// HTTP tracing shared by both implementations (D3): one server span per request, exported over
// OTLP/HTTP (Jaeger in the Docker phase). Off unless a composition root asks for it.
import { SpanKind, SpanStatusCode, type Span } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import type { FastifyInstance, FastifyRequest } from "fastify";

export interface Tracing {
  /** Adds the request hooks; call before the server listens. */
  instrument(app: FastifyInstance): void;
  shutdown(): Promise<void>;
}

export function startTracing(opts: { endpoint: string; service: string }): Tracing {
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": opts.service }),
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({ url: new URL("/v1/traces", opts.endpoint).href }),
      }),
    ],
  });
  const tracer = provider.getTracer("katajam-http");
  const spans = new WeakMap<FastifyRequest, Span>();
  return {
    instrument(app) {
      app.addHook("onRequest", async (request) => {
        // the route template, never the raw URL: ids and query strings stay out of the traces
        const route = request.routeOptions.url ?? "unmatched";
        spans.set(
          request,
          tracer.startSpan(`${request.method} ${route}`, {
            kind: SpanKind.SERVER,
            attributes: { "http.request.method": request.method, "http.route": route },
          }),
        );
      });
      app.addHook("onResponse", async (request, reply) => {
        const span = spans.get(request);
        if (!span) return;
        span.setAttribute("http.response.status_code", reply.statusCode);
        if (reply.statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
        span.end();
      });
    },
    shutdown: () => provider.shutdown(),
  };
}

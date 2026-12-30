# judging-rush, 2026-12-30: the hexagonal server ran out of memory

## The night run of 2026-12-29 (v1.1.1, `b769c97`), as measured

`make docker-load`, 200 VUs, 5 minutes per run, PostgreSQL 17. The third hexagonal run lost the server (EOF,
connection reset, then connection refused); the runs after it did not happen. Its container log was lost.

| Run | requests | requests/s | p95 | errors |
| --- | --- | --- | --- | --- |
| control 1 | 40289 | 128.8 | 1998.11 ms | 0 % |
| control 2 | 38894 | 124.8 | 2214.87 ms | 0 % |
| control 3 | 40463 | 129.8 | 1960.34 ms | 0 % |
| control 4 | 40205 | 128.9 | 1970.26 ms | 0 % |
| control 5 | 41204 | 131.3 | 1970.49 ms | 0 % |
| hexagonal 1 | 59465 | 190.3 | 1470.74 ms | 0 % |
| hexagonal 2 | 57421 | 183.3 | 1749.31 ms | 0 % |
| hexagonal 3 | 592170 | 1898 | 1145.48 ms | 92.29 % |

The rate and latency of hexagonal run 3 count the refused requests: they are not server figures.

## Reproduced on `b769c97`

One 20-minute hexagonal run: the server exited after about 11 minutes with `FATAL ERROR: Ineffective
mark-compacts near heap limit ... JavaScript heap out of memory`, exit code 139, `OOMKilled=false` (V8 heap
limit 408 MiB in a 768 MiB container). About 80,000 requests had been answered. In four 5-minute runs the
container grew to about 390 MiB and did not exit. During them the outbox held 29,166 and 32,492 events
waiting, of 33,026 and 36,374.

## Cause

Each response queued one more pass of the outbox dispatcher, and each pass read every pending event. The
dispatcher could not keep up: it shared the 10 connections of the pool with 200 users and made four round
trips per event, so the backlog, the queued requests and each read grew without bound. Fixed in 1.1.2 (see
the changelog). The memory and container limits are unchanged.

## After the fix (1.1.2), sustained hexagonal load

One run of 57 minutes: 543591 requests, 158.7 requests/s, p95 1786.06 ms, errors
0 % (`sustained-hexagonal.json`), 3.3 times the requests answered before the night run
lost the server. The server stayed up; its container memory, sampled every 10 s, peaked at 115 MiB.
The status counters of the server showed only the 200s of the load besides the seed's expected 403 and 422.
Latency is still above the profile's 500 ms gate. The five-run comparison has not been repeated on 1.1.2.
Other jobs were running on the machine, so rates are not comparable with the night run.

Two earlier runs on the same code also kept the server up but reported errors:

| Run | requests | errors | peak memory | File |
| --- | --- | --- | --- | --- |
| 65 min | 810298 | 21.04 % | 116 MiB | `sustained-hexagonal-65m.json` |
| 58 min | 536832 | 5.27 % | 120 MiB | `sustained-hexagonal-58m.json` |

## Where those errors came from: expired load tokens

The load script took its tokens once and they last one hour of wall clock. A 62-minute run with the errors
counted by operation and status (`tokens-and-retention-62m.json`) reported 49,186 errors, all `401` on votes,
and nothing else: no 5xx, no refused or reset connection. The first ones appear one hour after the tokens
were issued. The 58-minute run crossed the hour too: its samples show about 61 minutes of wall clock between
the start and the end of the load (the virtual machine's clock runs ahead of the timer k6 uses; 44 s of
drift were measured in the 62-minute run). The script now renews each token after 45 minutes and reports
errors by operation and status; a 4-minute run renewing every 60 s made 600 renewals with no error.

PostgreSQL did not run out of room: at most 456 MiB of its 768, no swap, no out-of-memory kill, and 327 MB
of a 10 GB data tmpfs.

## Outbox retention

Delivered events were never removed. They now are, after `KATAJAM_OUTBOX_RETENTION_SECONDS` (one day by
default, 900 s in `compose.yaml`). With 600 s in the 62-minute run, the outbox stopped growing after about
ten minutes and stayed between about 50,000 and 61,000 rows (43 to 52 MB) until the load ended
(`tokens-and-retention-62m-samples.txt`). PostgreSQL's memory stopped growing with it; the server's stayed
under 117 MiB. That run was the last code change to the server.

## Layered control

It has no outbox dispatcher. Outside test mode it posts the pending webhook deliveries after every
response, and those passes overlapped: in a test, 20 concurrent requests posted 250 deliveries 5,000 times.
One pass now runs at a time, 100 deliveries per read (`test/webhook-pending.test.ts`). Its outbox follows
the same retention. Its `webhook_deliveries` table was not emptied in
this run; its finished rows are removed with the same retention since 1.1.2 (see `CHANGELOG.md`, 1.1.2).

## Saved webhook deliveries

`webhook-load.json`: a short load with real webhooks (test mode off) and one `SIGKILL` of the server
at half time. Hexagonal: 4,787 events, 0 lost, 4 posted twice under the same delivery id, 0 left
pending. Control: 5,454 events, 0 lost, 4 posted twice, 0 left pending. While the load ran the sender
fell behind the requests (1,305 and 2,362 pending at the kill) and caught up in about 6 s after it.

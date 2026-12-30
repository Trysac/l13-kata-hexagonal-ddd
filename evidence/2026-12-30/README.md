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

Two earlier runs on the same code also kept the server up but reported errors, whose status codes were not
recorded (no connection failure, nothing in the server log):

| Run | requests | errors | peak memory | File |
| --- | --- | --- | --- | --- |
| 65 min | 810298 | 21.04 % | 116 MiB | `sustained-hexagonal-65m.json` |
| 58 min | 536832 | 5.27 % | 120 MiB | `sustained-hexagonal-58m.json` |

The load script takes its tokens once and they last one hour, which would explain the 65-minute run as 401s
after minute 60; for the 58-minute run that is only a guess. Keep `--duration` well under an hour.

The outbox is never pruned: PostgreSQL, whose data lives in memory in this compose file, used 637 of its
768 MiB with 285,000 events. A longer load than the ones above could reach that limit.

The control has no such dispatcher in test mode: it only stores the deliveries. Outside test mode it posts
the pending deliveries after every response, with nothing to stop two passes from sending the same one; not
measured here and not changed.

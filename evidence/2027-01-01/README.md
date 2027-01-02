# judging-rush, 2027-01-01: the full run of 1.1.2

`make docker-load` on `v1.1.2` (`aa16e7c`): 200 VUs, 5 minutes per run, five runs per side, PostgreSQL 17, k6 2.3.0,
Node.js 26.15.1, AMD Ryzen 7 4800H, 10 CPUs and 19 GiB for WSL2.
No other heavy job was running; short unit tests of other projects may have run at some point.

| Run | requests | requests/s | p50 | p95 | p99 | errors |
| --- | --- | --- | --- | --- | --- | --- |
| control 1 | 49361 | 154.5 | 1356.53 ms | 1645.7 ms | 3425.71 ms | 0 % |
| control 2 | 48423 | 151.2 | 1376.45 ms | 1682.81 ms | 3543.36 ms | 0 % |
| control 3 | 48903 | 153.1 | 1369.08 ms | 1623.1 ms | 3439.41 ms | 0 % |
| control 4 | 50171 | 157 | 1345.41 ms | 1516.99 ms | 3438.09 ms | 0 % |
| control 5 | 49994 | 155.8 | 1336.55 ms | 1574.84 ms | 3645.2 ms | 0 % |
| hexagonal 1 | 64651 | 202.1 | 1074.81 ms | 1155.93 ms | 3122.46 ms | 0 % |
| hexagonal 2 | 65223 | 201.9 | 1057.11 ms | 1177.47 ms | 3336.5 ms | 0 % |
| hexagonal 3 | 64985 | 202.6 | 1068.42 ms | 1158.45 ms | 3238.81 ms | 0 % |
| hexagonal 4 | 65227 | 203.3 | 1064.71 ms | 1152.53 ms | 3232.68 ms | 0 % |
| hexagonal 5 | 65392 | 203.6 | 1054.19 ms | 1173.32 ms | 3286.95 ms | 0 % |
| **control, median** | | **154.5** | 1356.53 ms | **1623.1 ms** | 3439.41 ms | 0 % |
| **hexagonal, median** | | **202.6** | 1064.71 ms | **1158.45 ms** | 3238.81 ms | 0 % |

In every run, 50 identical votes at once stored one.

## What it does not show

- The indicative thresholds of the profile (p95 under 500 ms) fail on both sides: 200 users without a pause saturate
  this laptop.
- The five control runs go first and the five hexagonal ones after, in the same order as the earlier runs. The sides
  were not interleaved.
- The load generator, the servers and the database share the machine.

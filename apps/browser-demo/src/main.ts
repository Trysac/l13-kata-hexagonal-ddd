// The demo page: a plain REST client of `./api/v1/*`. It never imports the core; the service
// worker (sw.ts) answers those requests in this tab.
import type { JamView, RatingView, SubmissionView, TeamView } from "#application/views.ts";
import type { DemoStatus } from "./sw.ts";

interface Problem {
  title: string;
  detail: string;
  code: string;
  status: number;
}
interface Board {
  status: "provisional" | "final";
  entries: { submissionId: string; teamName: string; ratingsCount?: number; rank?: number }[];
}
interface DemoUser {
  label: string;
  role: "judge" | "participant";
  handle: string;
  judgeType?: string;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $("status");

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

// ------------------------------------------------------------------ service worker
async function controller(): Promise<ServiceWorker> {
  const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller)
    await new Promise<void>((resolve) =>
      navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), {
        once: true,
      }),
    );
  return navigator.serviceWorker.controller ?? reg.active!;
}

function ask(worker: ServiceWorker, type: "reset" | "status"): Promise<DemoStatus> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (
      e: MessageEvent<{ ok: boolean; status: DemoStatus; error: string }>,
    ) => (e.data.ok ? resolve(e.data.status) : reject(new Error(e.data.error)));
    worker.postMessage({ type }, [channel.port2]);
  });
}

// ------------------------------------------------------------------ REST client
let token: string | null = null;
let instance = "";
const logList = $<HTMLOListElement>("log-list");

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const started = performance.now();
  const res = await fetch(new URL(`api/v1/${path}`, document.baseURI), {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const ms = (performance.now() - started).toFixed(1);
  logList.prepend(
    h(
      "li",
      {},
      h("code", {}, `${method} api/v1/${path.split("?")[0]}`),
      ` → ${res.status} in ${ms} ms`,
    ),
  );
  while (logList.children.length > 8) logList.lastElementChild!.remove();
  const seen = res.headers.get("x-demo-instance");
  if (seen && instance && seen !== instance) onRestarted();
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok)
    throw Object.assign(new Error((data as Problem).detail), { problem: data as Problem });
  return data as T;
}

const problemOf = (e: unknown): Problem | null => (e as { problem?: Problem }).problem ?? null;

// ------------------------------------------------------------------ state and rendering
let jam: JamView;
let subs: SubmissionView[] = [];
let selected: SubmissionView | null = null;
let lastCounts = new Map<string, number>();
let me: { handle: string; role: string } | null = null;

function renderUsers(status: DemoStatus) {
  const { judges, participants } = status.seed.people;
  const guest = judges.find((j) => j.judgeType === "guest");
  const staff = judges.find((j) => j.judgeType === "staff");
  const users: DemoUser[] = [
    ...(staff
      ? [{ label: "Staff judge", role: "judge" as const, handle: staff.handle, judgeType: "staff" }]
      : []),
    ...(guest
      ? [{ label: "Guest judge", role: "judge" as const, handle: guest.handle, judgeType: "guest" }]
      : []),
    ...participants
      .slice(0, 1)
      .map((p) => ({ label: "Participant", role: "participant" as const, handle: p })),
    { label: "A new guest judge", role: "judge", handle: "you-the-visitor", judgeType: "guest" },
  ];
  const box = $("who-options");
  box.replaceChildren(
    ...users.map((u, i) => {
      const id = `who-${i}`;
      const input = h("input", { type: "radio", name: "who", id, value: String(i) });
      if (i === 0) input.checked = true;
      return h(
        "div",
        { class: "option" },
        input,
        h("label", { for: id }, `${u.label} `, h("code", {}, u.handle)),
      );
    }),
  );
  const form = $<HTMLFormElement>("who-form");
  form.onsubmit = async (e) => {
    e.preventDefault();
    const choice = users[Number(new FormData(form).get("who"))]!;
    const out = $("who-result");
    try {
      const res = await call<{ accessToken: string; user: { handle: string; role: string } }>(
        "POST",
        "auth/demo-token",
        {
          role: choice.role,
          handle: choice.handle,
          ...(choice.judgeType ? { judgeType: choice.judgeType } : {}),
        },
      );
      token = res.accessToken;
      me = res.user;
      out.textContent = `Signed in as ${res.user.handle} (${res.user.role}). Now rate a submission below.`;
      if (selected) await openSubmission(selected.id);
    } catch (err) {
      out.textContent = `Sign-in failed: ${problemOf(err)?.title ?? String(err)}`;
    }
  };
}

function renderJam() {
  const s = jam.schedule as Record<string, string>;
  $("jam-card").replaceChildren(
    h("h3", {}, jam.title),
    h(
      "dl",
      { class: "facts" },
      h("dt", {}, "Phase"),
      h("dd", {}, h("span", { class: "pill" }, jam.phase)),
      h("dt", {}, "Theme"),
      h("dd", {}, String(jam.theme ?? "hidden until the jam starts")),
      h("dt", {}, "AI policy"),
      h("dd", {}, jam.aiPolicy),
      h("dt", {}, "Judging ends"),
      h("dd", {}, s.judgingEndsAt ?? ""),
      h("dt", {}, "Criteria"),
      h("dd", {}, jam.criteria.map((c) => `${c.name} ×${c.weight}`).join(", ")),
    ),
  );
}

function renderSubs() {
  $("sub-list").replaceChildren(
    ...subs.map((s) => {
      const b = h(
        "button",
        { type: "button", class: "sub" },
        h("span", { class: "sub-title" }, s.title),
        h("span", { class: "muted" }, s.teamName),
      );
      if (selected?.id === s.id) b.setAttribute("aria-current", "true");
      b.onclick = () => void openSubmission(s.id);
      return h("li", {}, b);
    }),
  );
}

async function openSubmission(id: string) {
  const sub = await call<SubmissionView>("GET", `submissions/${id}`);
  selected = sub;
  renderSubs();
  const team = await call<TeamView>("GET", `teams/${sub.teamId}`);
  let mine: RatingView | null = null;
  if (token) {
    try {
      mine = await call<RatingView>("GET", `submissions/${id}/ratings/me`);
    } catch {
      mine = null;
    }
  }
  const cover = sub.coverSvg
    ? h("img", {
        class: "cover",
        src: `data:image/svg+xml,${encodeURIComponent(sub.coverSvg)}`,
        alt: "",
        width: "96",
        height: "96",
      })
    : "";
  const form = h("form", { class: "rate" });
  const fields = h(
    "fieldset",
    {},
    h("legend", {}, mine ? "Change your rating (1 to 5)" : "Your rating (1 to 5)"),
  );
  for (const c of jam.criteria) {
    const fid = `score-${c.key}`;
    const sel = h("select", { id: fid, name: c.key });
    for (let v = 1; v <= 5; v++) {
      const o = h("option", { value: String(v) }, String(v));
      if (v === (mine?.scores[c.key] ?? 3)) o.selected = true;
      sel.append(o);
    }
    fields.append(h("div", { class: "score" }, h("label", { for: fid }, c.name), sel));
  }
  const result = h("p", { class: "result", role: "status", "aria-live": "polite" });
  const submit = h("button", { type: "submit" }, token ? "Cast rating" : "Sign in first (step 1)");
  if (!token) submit.disabled = true;
  form.append(fields, submit, result);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const scores = Object.fromEntries(
      jam.criteria.map((c) => [
        c.key,
        Number((form.elements.namedItem(c.key) as HTMLSelectElement).value),
      ]),
    );
    try {
      const r = await call<RatingView>("PUT", `submissions/${sub.id}/ratings/me`, { scores });
      result.textContent = `Rating stored for ${me?.handle ?? "you"} with weight ${r.weight}. The leaderboard below is updated.`;
      await refreshBoard(sub.id);
    } catch (err) {
      const p = problemOf(err);
      result.textContent = p
        ? `Rejected by the domain: ${p.title} (${p.status} ${p.code}). ${p.detail}`
        : String(err);
    }
  };
  $("sub-detail").replaceChildren(
    h(
      "div",
      { class: "head" },
      cover,
      h(
        "div",
        {},
        h("h3", {}, sub.title),
        h("p", { class: "muted" }, `${sub.teamName}${sub.late ? " · late (within grace)" : ""}`),
      ),
    ),
    h("p", {}, sub.description),
    h("h4", {}, `Team ${team.name}`),
    h(
      "ul",
      { class: "members" },
      ...team.members.map((m) =>
        h(
          "li",
          {},
          h("code", {}, m.handle),
          m.participantId === team.captainId ? " (captain)" : "",
        ),
      ),
    ),
    form,
  );
}

async function refreshBoard(changed?: string) {
  const board = await call<Board>("GET", `jams/${jam.slug}/leaderboard`);
  $("board-note").textContent =
    board.status === "provisional"
      ? "Provisional while the jam is in judging: submissions ordered by number of ratings."
      : "Final results.";
  $("board-rows").replaceChildren(
    ...board.entries.map((e, i) => {
      const n = e.ratingsCount ?? 0;
      const before = lastCounts.get(e.submissionId);
      const row = h(
        "tr",
        e.submissionId === changed ? { class: "changed" } : {},
        h("td", {}, String(e.rank ?? i + 1)),
        h("th", { scope: "row" }, e.teamName),
        h(
          "td",
          {},
          String(n),
          before !== undefined && n > before
            ? h("span", { class: "delta" }, ` +${n - before}`)
            : "",
        ),
      );
      return row;
    }),
  );
  lastCounts = new Map(board.entries.map((e) => [e.submissionId, e.ratingsCount ?? 0]));
}

async function loadData() {
  const jams = await call<{ data: JamView[] }>("GET", "jams");
  jam = jams.data.find((j) => j.phase === "judging") ?? jams.data[0]!;
  renderJam();
  subs = (await call<{ data: SubmissionView[] }>("GET", `jams/${jam.slug}/submissions?limit=100`))
    .data;
  selected = null;
  renderSubs();
  lastCounts = new Map();
  await refreshBoard();
}

function onRestarted() {
  instance = "";
  token = null;
  me = null;
  statusEl.textContent =
    "The browser stopped the service worker and its memory was lost; the demo was seeded again.";
  void ask(worker!, "status").then(async (s) => {
    instance = s.instance;
    renderUsers(s);
    await loadData();
  });
}

let worker: ServiceWorker | null = null;

async function main() {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) {
    statusEl.textContent =
      "This demo needs service workers (a current browser, over HTTPS or localhost).";
    return;
  }
  if (!("Temporal" in globalThis)) {
    statusEl.textContent =
      "This demo needs the JavaScript Temporal API (Chrome 144+, Edge 144+ or Firefox 139+).";
    return;
  }
  const started = performance.now();
  worker = await controller();
  const status = await ask(worker, "reset");
  instance = status.instance;
  const total = Math.round(performance.now() - started);
  statusEl.textContent =
    `Ready. The service worker replayed ${status.seed.records} seed records as ${status.seed.requests} ` +
    `REST requests through the core in ${status.seed.ms} ms (${total} ms including start-up).` +
    (status.seed.failures ? ` ${status.seed.failures} seed records failed.` : "");
  renderUsers(status);
  for (const id of ["who", "jam", "subs", "board", "log"]) $(id).hidden = false;
  await loadData();
  // keep the worker alive while the tab is open, and notice when the browser restarted it
  setInterval(() => {
    void ask(worker!, "status").then((s) => {
      if (instance && s.instance !== instance) onRestarted();
    });
  }, 20_000);
}

main().catch((e: unknown) => {
  statusEl.textContent = `The demo could not start: ${String(e)}`;
});

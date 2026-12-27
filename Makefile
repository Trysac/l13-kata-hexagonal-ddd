# L13 kata hexagonal + DDD. Local-only validation: no GitHub Actions (protocol §3.4).
SHELL := /bin/sh
.DEFAULT_GOAL := help
PNPM ?= npx -y pnpm@10.34.9
APP ?= hexagonal
export PNPM

.PHONY: help setup ci lint typecheck test mutation conformance server control demo demo-serve report validate-manifest docker-phase docker-load

help: ## List targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  %-20s %s\n", $$1, $$2}'

setup: ## Install dependencies, the pinned Hurl (vendored spec) and the pre-push hook
	$(PNPM) install --frozen-lockfile
	@command -v hurl >/dev/null 2>&1 || node vendor/katajam-spec/scripts/install-tools.ts  # pinned binary: Windows only
	cp hooks/pre-push .git/hooks/pre-push && chmod +x .git/hooks/pre-push

ci: ## Full local gate; logs to devlog/ci.jsonl
	sh scripts/ci.sh

lint: ## ESLint + Prettier check
	$(PNPM) exec eslint . && $(PNPM) exec prettier --check .

typecheck: ## TypeScript 7 type check
	node node_modules/typescript7/bin/tsc -p tsconfig.json
	node node_modules/typescript7/bin/tsc -p apps/browser-demo/tsconfig.json

test: ## Unit, property and port contract tests with coverage
	$(PNPM) exec vitest run --coverage

mutation: ## StrykerJS on packages/domain (several minutes; not part of make ci); report in reports/mutation/
	VITEST_SCOPE=core $(PNPM) exec stryker run stryker.config.mjs

conformance: ## KataJam suite against APP=hexagonal|control (base + CS that the app implements)
	node scripts/conformance.ts --app $(APP) --suite base

server: ## Hexagonal server on 127.0.0.1:21300 in test mode (STORE=pglite|memory)
	KATAJAM_TEST_MODE=true node apps/server/main.ts

control: ## Layered control on 127.0.0.1:21310 in test mode
	KATAJAM_TEST_MODE=true node apps/control-layered/main.ts

demo: ## Build the browser demo (static site, service worker + memory store) into apps/browser-demo/dist
	$(PNPM) exec vite build --config apps/browser-demo/vite.config.ts
	$(PNPM) exec vite build --config apps/browser-demo/vite.sw.config.ts

demo-serve: ## Serve the built demo on http://127.0.0.1:21320/ (run make demo first)
	$(PNPM) exec vite preview --config apps/browser-demo/vite.config.ts

report: ## Regenerate docs/development-report.md from devlog/
	node scripts/devlog-report.ts

validate-manifest: ## Validate portfolio.yaml against the portfolio-hub schema
	node scripts/validate-manifest.ts

docker-phase: ## Container tasks D1-D3 (PostgreSQL 17, Testcontainers, Mailpit, Jaeger)
	sh scripts/docker-phase.sh

docker-load: ## D4: judging-rush on both implementations (about 55 min, quiet machine)
	sh scripts/docker-load.sh

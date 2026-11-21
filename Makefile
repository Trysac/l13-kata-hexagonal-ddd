# L13 kata hexagonal + DDD. Local-only validation: no GitHub Actions (protocol §3.4).
SHELL := /bin/sh
.DEFAULT_GOAL := help
PNPM ?= npx -y pnpm@10.34.9
APP ?= hexagonal
export PNPM

.PHONY: help setup ci lint typecheck test conformance server control report validate-manifest docker-phase

help: ## List targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  %-20s %s\n", $$1, $$2}'

setup: ## Install dependencies, the pinned Hurl (vendored spec) and the pre-push hook
	$(PNPM) install --frozen-lockfile
	node vendor/katajam-spec/scripts/install-tools.ts
	cp hooks/pre-push .git/hooks/pre-push && chmod +x .git/hooks/pre-push

ci: ## Full local gate; logs to devlog/ci.jsonl
	sh scripts/ci.sh

lint: ## ESLint + Prettier check
	$(PNPM) exec eslint . && $(PNPM) exec prettier --check .

typecheck: ## TypeScript 7 type check
	node node_modules/typescript7/bin/tsc -p tsconfig.json

test: ## Unit, property and port contract tests with coverage
	$(PNPM) exec vitest run --coverage

conformance: ## KataJam suite against APP=hexagonal|control (base + CS that the app implements)
	node scripts/conformance.ts --app $(APP) --suite base

server: ## Hexagonal server on 127.0.0.1:21300 in test mode (STORE=pglite|memory)
	KATAJAM_TEST_MODE=true node apps/server/main.ts

control: ## Layered control on 127.0.0.1:21310 in test mode
	KATAJAM_TEST_MODE=true node apps/control-layered/main.ts

report: ## Regenerate docs/development-report.md from devlog/
	node scripts/devlog-report.ts

validate-manifest: ## Validate portfolio.yaml against the portfolio-hub schema
	node scripts/validate-manifest.ts

docker-phase: ## Container tasks (needs Docker authorized by Miguel)
	@echo "Docker phase is not authorized yet: see odd/tasks/docker-phase.md"; exit 1

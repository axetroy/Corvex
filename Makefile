.PHONY: build test lint typecheck run deploy

build:
	pnpm run build

test:
	pnpm test

lint:
	pnpm run lint

typecheck:
	pnpm run typecheck

run: build
	pnpm start server

deploy:
	docker compose --env-file .env -f deploy/compose.yaml pull corvex
	docker compose --env-file .env -f deploy/compose.yaml up -d

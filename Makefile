SHELL := /usr/bin/env bash

RELEASE ?= $(shell date -u +%Y%m%d%H%M%S)

.PHONY: build build-backend build-frontend package deploy rollback debug locations static-data static-build

build: build-backend build-frontend

build-backend:
	./scripts/build_backend.sh

build-frontend:
	./scripts/build_frontend.sh

package:
	./scripts/package_release.sh $(RELEASE)

deploy:
	./scripts/deploy_vps.sh $(RELEASE)

rollback:
	./scripts/rollback_vps.sh $(RELEASE)

debug:
	./scripts/debug_local.sh

# Regenerate backend/data/locations.csv from GeoNames (needs network access)
locations:
	python3 scripts/build_locations.py

# Precompute the static GitHub Pages data bundle from backend/tireswap.db
static-data:
	cargo run --release --manifest-path backend/Cargo.toml -- \
		--db-path backend/tireswap.db \
		--locations backend/data/locations.csv \
		--precompute frontend/public/data

# Build the static-mode frontend with the GitHub Pages project base path
static-build: static-data
	cd frontend && npm ci && VITE_BASE_PATH=/tireswap/ npm run build

IMAGE := pi-la:1.8.0

# Pass .env to the container only if it exists (keys stay out of the image).
ENV_FILE := $(if $(wildcard .env),--env-file .env,)

# Mount the project as /work and ./.pi as Pi's home, so session logs land here.
RUN := docker run --rm -it $(ENV_FILE) \
	-v $(CURDIR):/work \
	-v $(CURDIR)/.pi:/home/node/.pi \
	$(IMAGE)

.PHONY: help build install version pi route shell test harbor

help:  ## List targets
	@grep -E '^[a-z]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-8s %s\n", $$1, $$2}'

build:  ## Build the Pi 1.8.0 image
	docker build -t $(IMAGE) .

install: build  ## Build the image and register the plugin with Pi 1.8.0
	python3 scripts/register_plugin.py .pi/agent/settings.json /work/plugin/index.ts
	docker run --rm -v $(CURDIR):/work:ro -v $(CURDIR)/.pi:/home/node/.pi $(IMAGE) \
		pi --offline --list-models | grep copperline

version:  ## Check the pinned Pi version (should print 1.8.0)
	docker run --rm $(IMAGE) pi --version

pi:  ## Start Pi in the container
	@mkdir -p .pi
	$(RUN) pi

route:  ## Start Pi with the router (/route explains, /route off turns it off)
	@mkdir -p .pi
	$(RUN) pi --model copperline/router

shell:  ## Open a bash shell in the container
	@mkdir -p .pi
	$(RUN) bash

test:  ## Run the plugin unit tests inside the Pi image (Node 22)
	docker run --rm -v $(CURDIR):/work $(IMAGE) node --test plugin/test/*.test.ts

harbor:  ## Install Harbor 0.28.0 into ./.venv
	python3 -m venv .venv
	.venv/bin/pip install -q harbor==0.28.0
	.venv/bin/harbor --version

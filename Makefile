IMAGE := pi-la:1.8.0

# Pass .env to the container only if it exists (keys stay out of the image).
ENV_FILE := $(if $(wildcard .env),--env-file .env,)

# Mount the project as /work and ./.pi as Pi's home, so session logs land here.
RUN := docker run --rm -it $(ENV_FILE) \
	-v $(CURDIR):/work \
	-v $(CURDIR)/.pi:/home/node/.pi \
	$(IMAGE)

.PHONY: help build version pi shell test

help:  ## List targets
	@grep -E '^[a-z]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-8s %s\n", $$1, $$2}'

build:  ## Build the Pi 1.8.0 image
	docker build -t $(IMAGE) .

version:  ## Check the pinned Pi version (should print 1.8.0)
	docker run --rm $(IMAGE) pi --version

pi:  ## Start Pi in the container
	@mkdir -p .pi
	$(RUN) pi

shell:  ## Open a bash shell in the container
	@mkdir -p .pi
	$(RUN) bash

test:  ## Run the plugin unit tests inside the Pi image (Node 22)
	docker run --rm -v $(CURDIR):/work $(IMAGE) node --test plugin/test/*.test.ts
